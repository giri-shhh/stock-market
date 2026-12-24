import { OrderSession } from '@/features/chart-orders/OrderSession';
import type { NiftyOption } from '@/features/market-pulse/niftyOptionChart';
import { Dropdown } from '@/components/common/Dropdown';
import { ArrowsIn, ArrowsOut, ChartBar } from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { chartSlots, type ChartLayout, type ChartSlotId, type useChartWorkspace } from '@/features/market-pulse/chartWorkspace';
import { createChartSync, type ChartLink } from '@/features/market-pulse/chartSync';
import type { BrentDataService } from '@/features/market-pulse/brentDataService';
import { parseIndicators, parsePaneSizes, type IndicatorInstance, type PaneSizes } from '@/features/market-pulse/indicators/definitions';
import type { NiftyTimeframe } from '@/features/market-pulse/indicators/niftyCandles';
import { overviewIntervals, type OverviewInstrument } from '@/features/market-pulse/overviewChartData';
import type { useUpstoxMarket } from '@/features/market-pulse/useUpstoxMarket';
import { useRemembered } from '@/lib/remembered';
import type { ChartSearch } from '@/features/market-pulse/chartCatalog';
import { InstrumentPicker } from './InstrumentPicker';
import { ChartLayoutPicker } from './ChartLayoutPicker';
import { OverviewInstrumentChart, type ChartStudies } from './NiftyChartPanel';
import { NiftyDrawingTools, type CursorMode } from './NiftyDrawingTools';
import { defaultDrawingFlags, parseChartDrawings, type ChartDrawing, type DrawingFlags } from './niftyTrendLines';

type Workspace = ReturnType<typeof useChartWorkspace>;
const narrowWidth = 720;

function slotLabel(id: ChartSlotId) {
  return `Chart ${chartSlots.indexOf(id) + 1}`;
}

// Other secondary studies stay in memory only.
function parseSlotIndicators(raw: unknown) {
  return parseIndicators(raw)?.filter(instance => instance.priceAction || instance.book);
}

function useSlotStudies(preference: string, slot: ChartSlotId): ChartStudies {
  const [instances, setInstances] = useRemembered<IndicatorInstance[]>(`marketPulse:${preference}:${slot}Indicators:v1`, parseSlotIndicators, []);
  const [sizes, setSizes] = useState<PaneSizes>({});
  return { instances, setInstances, sizes, setSizes };
}

export function OverviewChart({ search, instruments, instrument, select, now, market, brent, timeframe, onTimeframe, workspace,
  workspaceInstruments, onOptions, studyPreference = 'nifty', initialStudies = [], drawingPreference }: {
  search?: ChartSearch; instruments?: OverviewInstrument[]; instrument: OverviewInstrument; select?: (id: string) => void;
  market?: ReturnType<typeof useUpstoxMarket>; brent?: BrentDataService; now: number;
  timeframe: NiftyTimeframe; onTimeframe: (timeframe: NiftyTimeframe) => void; workspace: Workspace;
  workspaceInstruments?: Partial<Record<ChartSlotId, OverviewInstrument>>;
  onOptions?: (option?: NiftyOption) => void;
  studyPreference?: string;
  initialStudies?: IndicatorInstance[];
  drawingPreference?: string;
}) {
  const { active, chooseLayout, expanded, inlineLayout, inlineLayouts, layout, layoutSlots, narrow, setActive, setExpanded, setNarrow,
    slots, visibleSlots, sync, optionsPreset } = workspace;
  const showWorkspace = expanded || inlineLayout;
  const sharedDrawings = inlineLayouts;
  const showHeader = showWorkspace || sharedDrawings;
  const selectedSlot = visibleSlots.includes(active) ? active : visibleSlots[0];
  const title = useId();
  const view = useRef<HTMLDivElement>(null);
  const inlineLayoutTrigger = useRef<HTMLButtonElement>(null);
  const inlineExpand = useRef<HTMLButtonElement>(null);
  const workspaceLayout = useRef<HTMLButtonElement>(null);
  const sharedInstrument = useRef<HTMLButtonElement>(null);
  const focusInstrument = useRef(false);
  const expandSource = useRef<'layout' | 'expand'>(null);
  const wantsExpanded = useRef(false);
  const [chartControlsTarget, setChartControlsTarget] = useState<HTMLDivElement | null>(null);
  const [timeframeTarget, setTimeframeTarget] = useState<HTMLDivElement | null>(null);
  const [fitControlTarget, setFitControlTarget] = useState<HTMLDivElement | null>(null);
  const [drawingToolsTarget, setDrawingToolsTarget] = useState<HTMLDivElement | null>(null);
  const [controller] = useState(createChartSync);
  const [links] = useState(() => Object.fromEntries(chartSlots.map((id) => [id, { id, controller }])) as Record<ChartSlotId, ChartLink>);
  const supported = useRef<Partial<Record<ChartSlotId, readonly NiftyTimeframe[]>>>({});
  const reportIntervals = useCallback((id: ChartSlotId, intervals: readonly NiftyTimeframe[] | undefined) => {
    supported.current[id] = intervals;
  }, []);
  const [intervalAttempt, setIntervalAttempt] = useState<NiftyTimeframe>();
  const sharedSelection = workspaceInstruments === undefined;
  const current = showWorkspace ? workspaceInstruments ?? { primary: instrument, second: instrument, third: instrument, fourth: instrument }
    : { primary: instrument };
  const slotTimeframe = (id: ChartSlotId) => id === 'primary' && (!showWorkspace || sharedSelection) ? timeframe : slots[id].timeframe;
  const scope = JSON.stringify([expanded, layout, optionsPreset,
    visibleSlots.map((id) => [id, current[id]?.id, slotTimeframe(id)])]);
  useLayoutEffect(() => {
    controller.configure(scope, showWorkspace && sync.crosshair, showWorkspace && sync.dateRange);
  }, [controller, scope, showWorkspace, sync.crosshair, sync.dateRange]);
  useLayoutEffect(() => () => controller.configure('', false, false), [controller]);
  const [instances, setInstances] = useRemembered<IndicatorInstance[]>(`marketPulse:${studyPreference}Indicators:v1`, parseIndicators, initialStudies);
  const [sizes, setSizes] = useRemembered<PaneSizes>(`marketPulse:${studyPreference}PaneSizes:v1`, parsePaneSizes, {});
  const studies = {
    primary: { instances, setInstances, sizes, setSizes },
    second: useSlotStudies(studyPreference, 'second'),
    third: useSlotStudies(studyPreference, 'third'),
    fourth: useSlotStudies(studyPreference, 'fourth'),
  };
  const activeInstrument = current[selectedSlot];

  useLayoutEffect(() => {
    if (focusInstrument.current && sharedInstrument.current) {
      sharedInstrument.current.focus({ preventScroll: true });
      focusInstrument.current = false;
    }
  }, [selectedSlot, activeInstrument]);

  const collapse = useCallback(() => {
    wantsExpanded.current = false;
    setExpanded(false);
    setIntervalAttempt(undefined);
    if (view.current && document.fullscreenElement === view.current) void document.exitFullscreen().catch(() => {});
  }, [setExpanded]);

  useEffect(() => {
    if (!expanded) return;
    let fullscreen = document.fullscreenElement === view.current;
    const changed = () => {
      if (fullscreen && document.fullscreenElement !== view.current) collapse();
      fullscreen = document.fullscreenElement === view.current;
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [expanded, collapse]);

  useLayoutEffect(() => {
    const element = view.current;
    if (!expanded || !element) {
      if (expandSource.current) {
        (expandSource.current === 'layout' ? inlineLayoutTrigger : inlineExpand).current?.focus({ preventScroll: true });
        expandSource.current = null;
      }
      return;
    }
    const measure = () => setNarrow((element.clientWidth || window.innerWidth) < narrowWidth);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(element);
    window.addEventListener('resize', measure);

    // Keep focus inside the expanded view in browsers that decline native fullscreen.
    const siblings: HTMLElement[] = [];
    for (let branch: HTMLElement | null = element; branch?.parentElement; branch = branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling === branch || !(sibling instanceof HTMLElement) || sibling.hasAttribute('inert')) continue;
        sibling.setAttribute('inert', '');
        siblings.push(sibling);
      }
      if (branch.parentElement === document.body) break;
    }
    workspaceLayout.current?.focus({ preventScroll: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      siblings.forEach((sibling) => sibling.removeAttribute('inert'));
    };
  }, [expanded, setNarrow]);

  const expand = (source: 'layout' | 'expand') => {
    wantsExpanded.current = true;
    expandSource.current = source;
    setNarrow(window.innerWidth < narrowWidth);
    workspace.open(instrument, timeframe);
    const element = view.current;
    if (document.fullscreenEnabled && element?.requestFullscreen) {
      void element.requestFullscreen().then(() => {
        if (!wantsExpanded.current && document.fullscreenElement === element) return document.exitFullscreen();
      }).catch(() => {});
    }
  };
  const selectLayout = (next: ChartLayout) => {
    if (!showWorkspace && next === 'single') return;
    setIntervalAttempt(undefined);
    chooseLayout(next, !showWorkspace ? { instrument, timeframe } : undefined);
    if (!expanded && !inlineLayouts) expand('layout');
  };
  const picker = (id: ChartSlotId, empty = false) => {
    if (!instruments || !select) return <strong>{instrument.label}</strong>;
    return <InstrumentPicker search={search} instruments={instruments} instrument={current[id]}
      ref={showWorkspace && !empty ? sharedInstrument : undefined}
      emptyLabel={empty ? `Select instrument for ${slotLabel(id).toLowerCase()}` : undefined}
      select={(next) => {
        if (!showWorkspace || sharedSelection) { select(next.id); return; }
        if (empty) focusInstrument.current = true;
        setIntervalAttempt(undefined);
        const targets = sync.symbol && !optionsPreset
          ? visibleSlots.filter((slot) => slot === id || current[slot]) : [id];
        if (targets.includes('primary')) select(next.id);
        workspace.changeInstrument(targets, next, id);
      }} />;
  };
  const updateInterval = (id: ChartSlotId, next: NiftyTimeframe) => {
    if (!showWorkspace) { onTimeframe(next); return; }
    const eligible = (sync.interval ? visibleSlots : [id]).filter((slot) => {
      const target = current[slot];
      return target && (supported.current[slot] ?? overviewIntervals(target)).includes(next);
    });
    if (sharedSelection && eligible.includes('primary')) onTimeframe(next);
    workspace.changeTimeframe(eligible, next);
    setIntervalAttempt(sync.interval && eligible.length < visibleSlots.filter((slot) => current[slot]).length ? next : undefined);
  };
  const workspaceControls = (inWorkspace: boolean, fitControl: ReactNode) => <>
    <ChartLayoutPicker layout={inWorkspace ? layout : 'single'} onLayout={selectLayout}
      optionsPreset={inWorkspace && optionsPreset} onOptions={onOptions && (() => {
        setIntervalAttempt(undefined);
        onOptions();
        if (!expanded && !inlineLayouts) expand('layout');
      })}
      trigger={inWorkspace ? workspaceLayout : inlineLayoutTrigger} sync={sync} symbolLocked={optionsPreset}
      sharedSelection={sharedSelection} onSync={(flag, enabled) => {
        if (flag === 'interval') setIntervalAttempt(undefined);
        workspace.setSync(flag, enabled);
      }} />
    {fitControl}
    <button ref={expanded ? undefined : inlineExpand} className="mp-nifty-control mp-nifty-fit" type="button"
      aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen chart'} title={expanded ? 'Exit fullscreen' : 'Fullscreen chart'}
      onClick={expanded ? collapse : () => expand('expand')}>
      {expanded ? <ArrowsIn size={16} aria-hidden="true" /> : <ArrowsOut size={16} aria-hidden="true" />}
    </button>
  </>;

  return <OrderSession openOption={onOptions}><div className="mp-chart-workspace" data-inline-layout={inlineLayout}>
    <div className="mp-chart-workspace-view" data-expanded={expanded} data-workspace={showWorkspace}
      data-shared-drawings={sharedDrawings} data-narrow={expanded && narrow} ref={view}
      role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined} aria-labelledby={expanded ? title : undefined}
      onKeyDown={(event) => {
        if (expanded && event.key === 'Escape' && !event.defaultPrevented) collapse();
      }}>
      {showHeader && <header className="mp-chart-workspace-header" role="group" aria-label="Chart controls">
        {expanded && <h2 id={title}>Chart workspace</h2>}
        <div className="mp-nifty-controls mp-chart-workspace-selectors">
          {expanded && narrow && layoutSlots.length > 1 && <Dropdown className="mp-nifty-control" aria-label="Visible chart"
            value={active} onChange={(event) => setActive(event.target.value as ChartSlotId)}>
            {layoutSlots.map((id) => <option key={id} value={id}>{slotLabel(id)}</option>)}
          </Dropdown>}
          {activeInstrument && (optionsPreset ? <>
            <ChartBar className="mp-panel-icon" size={19} weight="fill" aria-hidden="true" />
            <strong>{activeInstrument.label}</strong>
          </> : picker(selectedSlot))}
          <div className="mp-chart-workspace-tools" ref={setTimeframeTarget} />
        </div>
        <div className="mp-nifty-controls mp-chart-workspace-actions">
          <div className="mp-chart-workspace-tools" ref={setChartControlsTarget} />
          {workspaceControls(showWorkspace, <div className="mp-chart-workspace-tools" ref={setFitControlTarget} />)}
        </div>
      </header>}
      <div className="mp-chart-workspace-body">
        {sharedDrawings && <div className="mp-chart-workspace-drawing" ref={setDrawingToolsTarget} />}
        <div className="mp-chart-workspace-grid" data-layout={showWorkspace ? layout : 'single'}
          data-multiple-charts={visibleSlots.length > 1}
          data-toolbar-title={showHeader && (optionsPreset || visibleSlots.length === 1)}>
          {chartSlots.map((id) => {
            return <OverviewChartSlot key={id} id={id} visible={visibleSlots.includes(id)} active={id === selectedSlot}
              workspace={showWorkspace} activate={() => setActive(id)} instrument={current[id]}
              instrumentControl={!showHeader ? picker('primary') : !current[id] ? optionsPreset && (id === 'second' || id === 'third')
                ? <span>Select a {id === 'second' ? 'call' : 'put'} from the option chain</span>
                : <>{slots[id].instrument && <span role="status">Saved instrument unavailable.</span>}{picker(id, true)}</> : undefined}
              layoutControls={!showHeader ? (fitControl) => workspaceControls(false, fitControl) : undefined}
              chartControlsTarget={id === selectedSlot ? chartControlsTarget : null}
              timeframeTarget={id === selectedSlot ? timeframeTarget : null}
              fitControlTarget={id === selectedSlot ? fitControlTarget : null}
              drawingToolsTarget={sharedDrawings && id === selectedSlot ? drawingToolsTarget : null}
              sharedDrawings={sharedDrawings} studies={studies[id]}
              bookLayout={showWorkspace && optionsPreset ? 'options' : showWorkspace && layout !== 'single' ? layout : undefined}
              drawingPreference={drawingPreference ? `${drawingPreference}:${id}` : undefined}
              now={now} market={market} brent={brent}
              chartLink={showWorkspace ? links[id] : undefined} reportIntervals={reportIntervals}
              intervalAttempt={showWorkspace && sync.interval ? intervalAttempt : undefined}
              timeframe={slotTimeframe(id)}
              onTimeframe={(next) => updateInterval(id, next)} />;
          })}
        </div>
      </div>
    </div>
  </div></OrderSession>;
}

function OverviewChartSlot({ id, visible, active, workspace, activate, instrument, instrumentControl,
  layoutControls, chartControlsTarget, timeframeTarget, fitControlTarget, drawingToolsTarget, sharedDrawings, studies,
  intervalAttempt, reportIntervals, drawingPreference, bookLayout, ...data }: {
  id: ChartSlotId; visible: boolean; active: boolean; workspace: boolean; activate: () => void;
  instrument?: OverviewInstrument; instrumentControl?: ReactNode; layoutControls?: (fitControl: ReactNode) => ReactNode;
  chartControlsTarget: HTMLElement | null; fitControlTarget: HTMLElement | null; drawingToolsTarget: HTMLElement | null;
  timeframeTarget: HTMLElement | null;
  sharedDrawings: boolean; studies: ChartStudies; bookLayout?: string;
  now: number; market?: ReturnType<typeof useUpstoxMarket>; brent?: BrentDataService;
  timeframe: NiftyTimeframe; onTimeframe: (next: NiftyTimeframe) => void;
  chartLink?: ChartLink;
  intervalAttempt?: NiftyTimeframe;
  drawingPreference?: string;
  reportIntervals: (id: ChartSlotId, intervals: readonly NiftyTimeframe[] | undefined) => void;
}) {
  const { instances, setInstances } = studies;
  const currentStudies = useMemo(() => instances.filter(item => !item.book || item.layout === bookLayout), [instances, bookLayout]);
  const updateStudies = useCallback<ChartStudies['setInstances']>(next => {
    setInstances(all => {
      const active = all.filter(item => !item.book || item.layout === bookLayout);
      const updated = typeof next === 'function' ? next(active) : next;
      return [...updated.map(item => item.book && item.layout !== bookLayout ? { ...item, layout: bookLayout } : item),
        ...all.filter(item => item.book && item.layout !== bookLayout)];
    });
  }, [setInstances, bookLayout]);
  // Keep drawings when the chart and its data consumers unmount.
  const [drawings, updateDrawings] = useRemembered<ChartDrawing[]>(drawingPreference, parseChartDrawings, []);
  const [cursorMode, onCursorChange] = useState<CursorMode>('Cross');
  const [magnet, onMagnetChange] = useState(false);
  const [flags, setFlags] = useState<Record<string, DrawingFlags>>({});
  const [intervals, setIntervals] = useState<readonly NiftyTimeframe[]>();
  const updateIntervals = useCallback((next: readonly NiftyTimeframe[] | undefined) => {
    reportIntervals(id, next);
    setIntervals(next);
  }, [id, reportIntervals]);
  if (!visible) return null;
  // Let the plot see the pointer down while the pane is still inactive.
  return <div className="mp-chart-workspace-slot" data-slot={id} data-active={active}
    role={workspace ? 'group' : undefined} aria-label={workspace ? slotLabel(id) : undefined}
    tabIndex={workspace ? 0 : undefined} onPointerDown={workspace ? activate : undefined}
    onFocusCapture={workspace ? activate : undefined} onClick={workspace ? activate : undefined}>
    {instrument ? <OverviewInstrumentChart instrument={instrument} {...data} {...studies} instances={currentStudies} setInstances={updateStudies}
      instrumentControl={instrumentControl} layoutControls={layoutControls} sharedControls={workspace || sharedDrawings} toolsActive={active}
      reportIntervals={updateIntervals}
      intervalNotice={intervalAttempt && !(intervals ?? overviewIntervals(instrument)).includes(intervalAttempt)
        ? `${intervalAttempt} is unavailable for ${instrument.label}.` : undefined}
      chartControlsTarget={chartControlsTarget} timeframeTarget={timeframeTarget} fitControlTarget={fitControlTarget}
      drawingToolsTarget={drawingToolsTarget} sharedDrawings={sharedDrawings}
      drawings={drawings} updateDrawings={updateDrawings}
      cursorMode={cursorMode} onCursorChange={onCursorChange} magnet={magnet} onMagnetChange={onMagnetChange}
      drawingFlags={flags[instrument.id] ?? defaultDrawingFlags}
      onDrawingFlagsChange={(next) => setFlags((previous) => ({ ...previous, [instrument.id]: next }))} />
      : <div className="mp-chart-slot-empty">{instrumentControl}
        {drawingToolsTarget && createPortal(<NiftyDrawingTools />, drawingToolsTarget)}
      </div>}
  </div>;
}
