import { indicatorDefinition, indicatorSettings, type IndicatorSettings } from './definitions';
import { trueRange, type StudyCalculation, type StudyCandle, type StudyReading } from './studies';

export type IndicatorCandle = StudyCandle;

export interface StudyRequest {
  id: string;
  definitionId: string;
  period: number;
  settings?: IndicatorSettings;
  generation: number;
}

export interface ReplayRequest {
  from: number;
  candles: IndicatorCandle[];
  visibleFrom: number;
  studies: StudyRequest[];
}

export interface StudyResult {
  id: string;
  generation: number;
  rebuild: boolean;
  points: StudyPoint[];
}

export interface StudyPoint {
  start: number;
  value: number | null;
  outputs?: StudyReading['values'];
  direction?: StudyReading['direction'];
  falling?: boolean;
}

interface RunningStudy {
  generation: number;
  seed: number;
  calculation: StudyCalculation;
  next: number;
}

export class IndicatorReplay {
  private candles: IndicatorCandle[] = [];
  private ranges: number[] = [];
  private studies = new Map<string, RunningStudy>();
  sync({ from, candles, visibleFrom, studies }: ReplayRequest): StudyResult[] {
    const replacedStart = this.candles[from]?.start;
    // A provisional candle can already be visible even though the study has not committed it.
    const replacedTime = replacedStart !== undefined && replacedStart !== candles[0]?.start;
    this.candles.length = from;
    this.ranges.length = from;
    for (const candle of candles) {
      this.ranges.push(trueRange(candle, this.candles.at(-1)?.close));
      this.candles.push(candle);
    }
    const nextStudies = new Map<string, RunningStudy>();
    const results: StudyResult[] = [];
    for (const { id, definitionId, period, generation, settings } of studies) {
      const definition = indicatorDefinition(definitionId);
      if (!definition?.create) continue;
      // Each study gets its own warm-up window, so loading older data for another period doesn't move its seed.
      const parameters = indicatorSettings(definition, settings);
      const seed = Math.max(0, visibleFrom - (definition.warmup?.(period, parameters) ?? period));
      let study = this.studies.get(id);
      const rebuild = !study || study.generation !== generation || study.seed !== seed || from < study.next
        || from === study.next && replacedTime;
      if (rebuild) study = { generation, seed, calculation: definition.create(period, parameters), next: seed };
      if (!study) continue;
      nextStudies.set(id, study);
      const points: StudyResult['points'] = [];
      if (rebuild || candles.length) {
        for (let index = study.next; index < this.candles.length; index++) {
          const bar = this.candles[index];
          const commit = index < this.candles.length - 1 || bar.completed;
          const { values, direction } = study.calculation(bar, this.ranges[index], commit);
          if (commit) study.next = index + 1;
          if (index >= visibleFrom) {
            points.push({ start: bar.start, value: values[0], ...(values.length > 1 && { outputs: values }),
              ...(direction && { direction }), ...(definition.needsVolume && definition.outputs[0].kind === 'histogram'
                && { falling: bar.close < (bar.open ?? bar.close) }) });
          }
        }
      }
      if (rebuild || points.length) results.push({ id, generation, rebuild, points });
    }
    this.studies = nextStudies;
    return results;
  }
}
