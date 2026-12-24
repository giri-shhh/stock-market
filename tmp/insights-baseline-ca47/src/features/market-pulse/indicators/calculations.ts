export type IndicatorState = { value: number | null };
export type Calculation = (previous: IndicatorState | undefined, close: number) => IndicatorState;

export function validPeriod(period: unknown): period is number {
  return typeof period === 'number' && Number.isSafeInteger(period) && period > 0;
}

function checkPeriod(period: number) {
  if (!validPeriod(period)) throw new RangeError('Length must be a positive integer.');
}

type EmaState = IndicatorState & { count: number; sum: number };

export function createEma(period: number): Calculation {
  checkPeriod(period);
  const alpha = 2 / (period + 1);
  return (state, close): EmaState => {
    const previous = state as EmaState | undefined;
    if (previous?.value != null) return { ...previous, value: previous.value + alpha * (close - previous.value) };
    const count = (previous?.count ?? 0) + 1;
    const sum = (previous?.sum ?? 0) + close;
    return { count, sum, value: count === period ? sum / period : null };
  };
}

type RsiState = IndicatorState & { close: number; count: number; gain: number; loss: number };

export function createRsi(period: number): Calculation {
  checkPeriod(period);
  return (state, close): RsiState => {
    const previous = state as RsiState | undefined;
    if (!previous) return { close, count: 0, gain: 0, loss: 0, value: null };
    const change = close - previous.close;
    const up = Math.max(0, change), down = Math.max(0, -change);
    const count = Math.min(period, previous.count + 1);
    const seeded = previous.count === period;
    const weight = seeded ? period - 1 : 1;
    const divisor = count === period ? period : 1;
    const gain = (previous.gain * weight + up) / divisor;
    const loss = (previous.loss * weight + down) / divisor;
    const value = count < period ? null : loss === 0 ? (gain === 0 ? 50 : 100) : 100 * (gain / (gain + loss));
    return { close, count, gain, loss, value };
  };
}

export function evaluateCloses(calculation: Calculation, closes: number[]) {
  let state: IndicatorState | undefined;
  return closes.map((close) => (state = calculation(state, close)).value);
}
