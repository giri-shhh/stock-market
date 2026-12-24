import { createEma, createRsi, type Calculation, type IndicatorState } from './calculations';

export interface StudyCandle {
  start: number;
  close: number;
  high?: number;
  low?: number;
  open?: number;
  volume?: number | null;
  session?: string;
  sessionComplete?: boolean;
  completed: boolean;
}

export interface StudyReading {
  values: (number | null)[];
  direction?: 'up' | 'down';
}

export type StudyCalculation = (bar: StudyCandle, trueRange: number, commit: boolean) => StudyReading;

export function fromCloses(factory: (period: number) => Calculation, period: number): StudyCalculation {
  const calculate = factory(period);
  let state: IndicatorState | undefined;
  return ({ close }, _range, commit) => {
    const next = calculate(state, close);
    if (commit) state = next;
    return { values: [next.value] };
  };
}

export const emaStudy = (period: number) => fromCloses(createEma, period);
export const rsiStudy = (period: number) => fromCloses(createRsi, period);

function rollingCloses(period: number, variance: boolean) {
  const values: number[] = [];
  let head = 0, mean = 0, squares = 0;
  return (close: number, commit: boolean) => {
    const full = values.length === period;
    const count = full ? period : values.length + 1;
    const previous = values[head];
    const change = full ? close - previous : close - mean;
    const nextMean = period === 1 ? close : mean + change / count;
    // Welford's update while growing, then the centered replacement formula for the rolling window.
    const nextSquares = variance && period > 1 ? Math.max(0, squares + change *
      (close - nextMean + (full ? previous - mean : 0))) : 0;
    if (commit) {
      values[head] = close;
      head = (head + 1) % period;
      mean = nextMean;
      squares = nextSquares;
    }
    return { ready: count === period, mean: nextMean, deviation: Math.sqrt(nextSquares / count) };
  };
}

export function smaStudy(period: number): StudyCalculation {
  const rolling = rollingCloses(period, false);
  return ({ close }, _range, commit) => {
    const { ready, mean } = rolling(close, commit);
    return { values: [ready ? mean : null] };
  };
}

export function bollingerStudy(period: number, multiplier: number): StudyCalculation {
  const rolling = rollingCloses(period, true);
  return ({ close }, _range, commit) => {
    const { ready, mean, deviation } = rolling(close, commit);
    const width = deviation * multiplier;
    return { values: ready ? [mean + width, mean, mean - width] : [null, null, null] };
  };
}

export function trueRange(bar: StudyCandle, previousClose?: number) {
  const high = bar.high ?? bar.close, low = bar.low ?? bar.close;
  return previousClose === undefined ? high - low
    : Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose));
}

function wilderAtr(period: number) {
  let count = 0, average = 0;
  return (range: number, commit: boolean) => {
    const nextCount = Math.min(period, count + 1);
    const nextAverage = average + (range - average) / nextCount;
    if (commit) { count = nextCount; average = nextAverage; }
    return nextCount === period ? nextAverage : null;
  };
}

export function atrStudy(period: number): StudyCalculation {
  const atr = wilderAtr(period);
  return (_bar, range, commit) => ({ values: [atr(range, commit)] });
}

export function supertrendStudy(period: number, multiplier: number): StudyCalculation {
  const atr = wilderAtr(period);
  let prior: { upper: number; lower: number; close: number; direction: 'up' | 'down' } | undefined;
  return (bar, range, commit) => {
    const average = atr(range, commit);
    if (average === null) return { values: [null] };
    const midpoint = ((bar.high ?? bar.close) + (bar.low ?? bar.close)) / 2;
    const basicUpper = midpoint + multiplier * average;
    const basicLower = midpoint - multiplier * average;
    const upper = prior && basicUpper >= prior.upper && prior.close <= prior.upper ? prior.upper : basicUpper;
    const lower = prior && basicLower <= prior.lower && prior.close >= prior.lower ? prior.lower : basicLower;
    // Start bearish at the first valid ATR. Equality at the active band retains the prior direction.
    const direction = !prior ? 'down' : prior.direction === 'up'
      ? (bar.close < lower ? 'down' : 'up') : (bar.close > upper ? 'up' : 'down');
    if (commit) prior = { upper, lower, close: bar.close, direction };
    return { values: [direction === 'up' ? lower : upper], direction };
  };
}

export const volumeStudy: StudyCalculation = ({ volume }) => ({ values: [volume ?? null] });

export function vwapStudy(): StudyCalculation {
  let session: string | undefined, total = 0, amount = 0, complete = true;
  return (bar, _range, commit) => {
    const sameSession = bar.session === session;
    const nextComplete = (!sameSession || complete) && bar.sessionComplete !== false && bar.volume != null;
    const volume = bar.volume ?? 0;
    const typical = ((bar.high ?? bar.close) + (bar.low ?? bar.close) + bar.close) / 3;
    const nextTotal = (sameSession ? total : 0) + volume;
    const nextAmount = (sameSession ? amount : 0) + volume * typical;
    if (commit) { session = bar.session; complete = nextComplete; total = nextTotal; amount = nextAmount; }
    return { values: [nextComplete && nextTotal > 0 ? nextAmount / nextTotal : null] };
  };
}

export function macdStudy(fast: number, slow: number, signal: number): StudyCalculation {
  const fastEma = fromCloses(createEma, fast), slowEma = fromCloses(createEma, slow), signalEma = fromCloses(createEma, signal);
  return (bar, range, commit) => {
    const [fastValue] = fastEma(bar, range, commit).values;
    const [slowValue] = slowEma(bar, range, commit).values;
    if (fastValue === null || slowValue === null) return { values: [null, null, null] };
    const macd = fastValue - slowValue;
    const [average] = signalEma({ ...bar, close: macd }, range, commit).values;
    return { values: [average === null ? null : macd - average, macd, average] };
  };
}
