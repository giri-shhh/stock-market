import { HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import type { IChartApi, IPaneApi, IPriceLine, IPrimitivePaneView, ISeriesApi, Time, UTCTimestamp } from 'lightweight-charts';
import { indicatorDefinition, type IndicatorDefinition, type IndicatorInstance, type PaneSizes } from '@/features/market-pulse/indicators/definitions';
import type { IndicatorCandle, ReplayRequest, StudyPoint, StudyRequest, StudyResult } from '@/features/market-pulse/indicators/replay';
import { formatValue } from '@/features/market-pulse/marketFormat';
import { readoutStart } from './niftyChartTimeline';

export const candleTime = (start: number) => Math.floor(start / 1000) as UTCTimestamp;
export type StudyAvailability = Partial<Record<string, string>>;

interface Plot {
  request: StudyRequest;
  definition: IndicatorDefinition;
  instance: IndicatorInstance;
  signature: string;
  enabled: boolean;
  series: (ISeriesApi<'Line'> | ISeriesApi<'Histogram'>)[];
  pane?: IPaneApi<Time>;
  scaleAnchor?: { series: ISeriesApi<'Line'>; value: number };
  guides: IPriceLine[];
  points: Map<number, StudyPoint>;
  starts: number[];
  refreshDrawing?: () => void;
}

function drawing(chart: IChartApi, series: ISeriesApi<'Line'>, plot: Plot, bearish: () => string) {
  let repaint: (() => void) | undefined;
  const band = plot.definition.bandFill;
  const view: IPrimitivePaneView = {
    zOrder: () => band ? 'bottom' : 'normal',
    renderer: () => ({
      draw: (target) => {
        if (!plot.instance.visible || !plot.enabled || (band && !plot.instance.fill)) return;
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          const scale = chart.timeScale();
          const range = scale.getVisibleRange();
          if (!range || typeof range.from !== 'number' || typeof range.to !== 'number') return;
          const from = range.from * 1000;
          let first = 0, end = plot.starts.length;
          while (first < end) {
            const middle = (first + end) >>> 1;
            if (plot.starts[middle] < from) first = middle + 1;
            else end = middle;
          }
          const visible: { x: number; y: number; lower?: number; direction?: StudyPoint['direction'] }[] = [];
          for (let index = Math.max(0, first - 1); index < plot.starts.length; index++) {
            const point = plot.points.get(plot.starts[index])!;
            const x = scale.timeToCoordinate(candleTime(point.start));
            const y = point.value === null ? null : series.priceToCoordinate(point.value);
            const lower = point.outputs?.[2];
            const bottom = lower == null ? undefined : series.priceToCoordinate(lower) ?? undefined;
            if (x !== null && y !== null) visible.push({ x, y, lower: bottom, direction: point.direction });
            if (x !== null && x > mediaSize.width) break;
          }
          if (band) {
            const bounds = visible.filter((point) => point.lower !== undefined);
            if (bounds.length < 2) return;
            context.beginPath();
            bounds.forEach(({ x, y }, index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
            for (let index = bounds.length - 1; index >= 0; index--) context.lineTo(bounds[index].x, bounds[index].lower!);
            context.closePath();
            context.fillStyle = plot.instance.color + '20';
            context.fill();
            return;
          }

          context.lineWidth = 2;
          context.lineCap = 'round';
          for (let index = 0; index < visible.length; index++) {
            const point = visible[index], prior = visible[index - 1];
            context.strokeStyle = point.direction === 'up' ? plot.instance.color : bearish();
            context.beginPath();
            if (prior?.direction === point.direction) context.moveTo(prior.x, prior.y);
            else context.moveTo(point.x - 0.4, point.y);
            context.lineTo(point.x, point.y);
            context.stroke();
          }
        });
      },
    }),
  };
  series.attachPrimitive({ attached: ({ requestUpdate }) => { repaint = requestUpdate; }, paneViews: () => [view] });
  return () => repaint?.();
}

function sameCandle(before: IndicatorCandle, after: IndicatorCandle) {
  return before.start === after.start && before.open === after.open && before.high === after.high && before.low === after.low
    && before.close === after.close && before.completed === after.completed && before.volume === after.volume
    && before.session === after.session && before.sessionComplete === after.sessionComplete;
}

export function createIndicatorPlot(chart: IChartApi, host: HTMLElement, saveSizes: (sizes: PaneSizes) => void) {
  const plots = new Map<string, Plot>();
  const legends = new Map<string, HTMLElement>();
  const outputs = new Map<string, Map<number, HTMLOutputElement>>();
  let worker: Worker | undefined;
  let past: readonly IndicatorCandle[] = [];
  let current: readonly IndicatorCandle[] = [];
  let generation = 0;
  let selected: UTCTimestamp | undefined;
  let colors = { guide: '', up: '#32c995', down: '#fc656c' };
  let paneFactors: PaneSizes = {};
  let pendingSave: ReturnType<typeof setTimeout> | undefined;
  let priceStudyCount = 0;

  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(positionLegends);
  const factors = (): PaneSizes => {
    const panes = [...plots].filter(([, plot]) => plot.pane);
    if (!panes.length) return {};
    return Object.fromEntries([['price', chart.panes()[0].getStretchFactor()],
      ...panes.map(([id, plot]) => [id, plot.pane!.getStretchFactor()])]);
  };
  function saveResize() {
    clearTimeout(pendingSave);
    const next = factors();
    if (Object.keys(next).some((id) => paneFactors[id] !== next[id])) {
      paneFactors = next;
      saveSizes(next);
    }
  }

  function positionLegends() {
    const bounds = host.getBoundingClientRect();
    for (const [id, plot] of plots) {
      const paneBounds = plot.pane?.getHTMLElement()?.getBoundingClientRect();
      const legend = legends.get(id);
      if (legend && paneBounds) legend.style.top = `${paneBounds.top - bounds.top}px`;
    }
    clearTimeout(pendingSave);
    pendingSave = setTimeout(saveResize, 120);
  }
  window.addEventListener('pointerup', saveResize);

  function showValues() {
    const start = readoutStart(selected, current.at(-1)?.start);
    for (const [id, nodes] of outputs) {
      const plot = plots.get(id);
      const point = start === undefined ? undefined : plot?.points.get(start);
      for (const [index, output] of nodes) {
        const value = point?.outputs ? point.outputs[index] : point?.value;
        const text = value == null ? '—' : formatValue(value, 2);
        if (output.textContent !== text) output.textContent = text;
        const kind = plot?.definition.outputs[index].kind;
        if (plot && (kind === 'trend' || kind === 'histogram')) {
          const bearish = kind === 'trend' ? point?.direction === 'down' : plot.definition.needsVolume
            ? point?.falling : value != null && value < 0;
          output.style.color = bearish ? colors.down : kind === 'histogram' && !plot.definition.needsVolume
            ? colors.up : plot.instance.color;
        }
      }
    }
  }

  function dataFor(plot: Plot, index: number, points: StudyPoint[]) {
    const histogram = plot.definition.outputs[index].kind === 'histogram';
    return points.map((point) => {
      const time = candleTime(point.start);
      const value = point.outputs ? point.outputs[index] : point.value;
      if (value === null) return { time };
      if (!histogram) return { time, value };
      const volume = plot.definition.needsVolume;
      const risingColor = volume ? plot.instance.color : colors.up;
      return { time, value, color: (volume ? point.falling : value < 0) ? colors.down + '90' : risingColor + '90' };
    });
  }

  function render(plot: Plot, points: StudyPoint[], rebuild: boolean) {
    plot.series.forEach((series, index) => {
      const data = dataFor(plot, index, points);
      if (rebuild) series.setData(data);
      else for (const point of data) series.update(point);
    });
    const anchor = plot.scaleAnchor;
    if (anchor) {
      const data = points.map(({ start }) => ({ time: candleTime(start), value: anchor.value }));
      if (rebuild) anchor.series.setData(data);
      else for (const point of data) anchor.series.update(point);
    }
    plot.refreshDrawing?.();
  }

  function receive({ data }: MessageEvent<StudyResult[]>) {
    for (const { id, generation, rebuild, points } of data) {
      const plot = plots.get(id);
      if (!plot || plot.request.generation !== generation || !plot.enabled) continue;
      if (rebuild) { plot.points.clear(); plot.starts.length = 0; }
      for (const point of points) {
        if (!plot.points.has(point.start)) plot.starts.push(point.start);
        plot.points.set(point.start, point);
      }
      render(plot, points, rebuild);
    }
    showValues();
  }

  function applyStyle(plot: Plot) {
    plot.series.forEach((series, index) => series.applyOptions({
      color: plot.definition.outputs[index].color ?? plot.instance.color,
      visible: plot.instance.visible && plot.enabled,
    }));
    plot.scaleAnchor?.series.applyOptions({ visible: plot.instance.visible });
    plot.refreshDrawing?.();
  }

  function addPlot(instance: IndicatorInstance, sizes: PaneSizes, enabled: boolean, signature: string) {
    const definition = indicatorDefinition(instance.definitionId)!;
    const { range } = definition;
    const pane = instance.pane === 'lower' ? chart.addPane() : undefined;
    const target = pane ?? chart;
    if (pane) {
      if (![...plots.values()].some((plot) => plot.pane) && sizes.price) chart.panes()[0].setStretchFactor(sizes.price);
      pane.setStretchFactor(sizes[instance.id] ?? 0.36);
      pane.priceScale('right').applyOptions({ scaleMargins: { top: 0.24, bottom: 0.08 } });
      for (const item of chart.panes()) {
        const row = item.getHTMLElement();
        if (row) resize?.observe(row);
      }
    }
    const options = { color: instance.color, priceLineVisible: false, lastValueVisible: false };
    const priceScaleId = definition.needsVolume && definition.outputs[0].kind === 'histogram' ? 'study-volume' : 'right';
    const series = definition.outputs.map(({ color, kind }) => {
      if (kind === 'histogram') return target.addSeries(HistogramSeries, { ...options, priceScaleId, base: 0,
        ...(definition.needsVolume && { priceFormat: { type: 'volume' as const } }) });
      return target.addSeries(LineSeries, { ...options, color: color ?? instance.color, lineWidth: 2,
        lineVisible: kind !== 'trend', ...(range && {
          autoscaleInfoProvider: () => ({ priceRange: { minValue: range.min, maxValue: range.max } }),
        }) });
    });
    if (priceScaleId === 'study-volume') series[0].priceScale().applyOptions({ scaleMargins: { top: 0.83, bottom: 0 } });

    const scaleAnchor = range && pane ? {
      series: pane.addSeries(LineSeries, { ...options, lineVisible: false, crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => ({ priceRange: { minValue: range.min, maxValue: range.max } }) }),
      value: (range.min + range.max) / 2,
    } : undefined;
    const guides = (range?.guides ?? (definition.id === 'macd' ? [0] : [])).map((price) =>
      (scaleAnchor?.series ?? series[0]).createPriceLine({ price, color: colors.guide,
        lineStyle: LineStyle.Dashed, axisLabelVisible: range !== undefined }));
    const request = { id: instance.id, definitionId: definition.id, period: instance.period,
      settings: instance.settings, generation: ++generation };
    const plot: Plot = { request, definition, instance, signature, enabled, pane, series, scaleAnchor, guides,
      points: new Map(), starts: [] };
    if (definition.bandFill || definition.outputs[0].kind === 'trend')
      plot.refreshDrawing = drawing(chart, series[0] as ISeriesApi<'Line'>, plot, () => colors.down);
    applyStyle(plot);
    return plot;
  }

  return {
    sync(instances: IndicatorInstance[], warmup: readonly IndicatorCandle[], candles: readonly IndicatorCandle[],
      unavailable: StudyAvailability, sizes: PaneSizes) {
      instances = instances.filter(({ definitionId }) => indicatorDefinition(definitionId)?.create);
      let settingsChanged = false, panesChanged = false;
      const ids = new Set(instances.map(({ id }) => id));
      for (const [id, plot] of plots) {
        if (ids.has(id)) continue;
        if (plot.pane) {
          const row = plot.pane.getHTMLElement();
          if (row) resize?.unobserve(row);
          panesChanged = true;
        }
        if (plot.scaleAnchor) chart.removeSeries(plot.scaleAnchor.series);
        for (const series of plot.series) chart.removeSeries(series);
        plots.delete(id);
        settingsChanged = true;
      }
      if (!instances.length) {
        worker?.terminate();
        worker = undefined;
        past = current = [];
        resize?.disconnect();
      }
      const nextPriceStudyCount = instances.filter(({ pane }) => pane === 'price').length;
      if ((priceStudyCount > 2) !== (nextPriceStudyCount > 2))
        chart.priceScale('right').applyOptions({ scaleMargins: { top: nextPriceStudyCount > 2 ? 0.22 : 0.2, bottom: 0.1 } });
      priceStudyCount = nextPriceStudyCount;

      let paneIndex = 1;
      for (const instance of instances) {
        const { id, color, visible, period, settings, fill } = instance;
        const enabled = !unavailable[instance.definitionId];
        const signature = JSON.stringify([period, settings, enabled]);
        let plot = plots.get(id);
        if (!plot) {
          plot = addPlot(instance, sizes, enabled, signature);
          plots.set(id, plot);
          settingsChanged = true;
          panesChanged ||= !!plot.pane;
        } else {
          const changed = plot.signature !== signature;
          const recolor = plot.instance.color !== color;
          const restyle = recolor || plot.instance.visible !== visible || plot.instance.fill !== fill || plot.enabled !== enabled;
          plot.instance = instance;
          plot.enabled = enabled;
          if (changed) {
            plot.signature = signature;
            plot.request = { ...plot.request, period, settings, generation: ++generation };
            plot.points.clear();
            plot.starts.length = 0;
            render(plot, [], true);
            settingsChanged = true;
          }
          if (restyle) applyStyle(plot);
          if (recolor && plot.definition.outputs.some(({ kind }) => kind === 'histogram')) render(plot, [...plot.points.values()], true);
        }
        if (plot.pane) {
          if (plot.pane.paneIndex() !== paneIndex) {
            plot.pane.moveTo(paneIndex);
            panesChanged = true;
          }
          paneIndex++;
        }
      }
      if (panesChanged) {
        paneFactors = factors();
        positionLegends();
      }
      if (typeof Worker === 'undefined' || !instances.length) return;
      if (!worker) {
        worker = new Worker(new URL('../../features/market-pulse/indicators/indicatorWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = receive;
      }
      const sameWarmup = warmup === past;
      let index = sameWarmup && current === candles ? current.length : 0;
      if (sameWarmup && current !== candles) {
        while (index < current.length && index < candles.length && sameCandle(current[index], candles[index])) index++;
      }
      if (!sameWarmup || index !== current.length || index !== candles.length || settingsChanged) {
        const request: ReplayRequest = {
          from: sameWarmup ? warmup.length + index : 0,
          candles: sameWarmup ? candles.slice(index) : [...warmup, ...candles],
          visibleFrom: warmup.length,
          studies: [...plots.values()].filter(({ enabled }) => enabled).map(({ request }) => request),
        };
        worker.postMessage(request);
      }
      past = warmup;
      current = candles;
      showValues();
    },
    colors(guide: string, up: string, down: string) {
      colors = { guide, up, down };
      for (const plot of plots.values()) {
        for (const item of plot.guides) item.applyOptions({ color: guide });
        if (plot.definition.outputs.some(({ kind }) => kind === 'histogram')) render(plot, [...plot.points.values()], true);
        plot.refreshDrawing?.();
      }
    },
    crosshair(time: UTCTimestamp | undefined) {
      selected = time;
      showValues();
    },
    output(id: string, index: number, node: HTMLOutputElement | null) {
      const nodes = outputs.get(id) ?? new Map<number, HTMLOutputElement>();
      if (node) nodes.set(index, node);
      else nodes.delete(index);
      if (nodes.size) outputs.set(id, nodes);
      else outputs.delete(id);
      showValues();
    },
    legend(id: string, node: HTMLElement | null) {
      if (node) legends.set(id, node);
      else legends.delete(id);
      positionLegends();
    },
    destroy() {
      worker?.terminate();
      resize?.disconnect();
      window.removeEventListener('pointerup', saveResize);
      clearTimeout(pendingSave);
    },
  };
}
