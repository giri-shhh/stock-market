import { memo, useId, useMemo } from 'react';
import { direction } from './quotes';

export function chartPath(values: number[]) {
  const data = values.filter(Number.isFinite);
  if (!data.length) return '';
  const low = Math.min(...data);
  const range = Math.max(...data) - low;
  if (!range) return 'M0 50H300';
  return data.map((price, i) => {
    const x = i * 300 / (data.length - 1);
    const y = 90 - (price - low) * 80 / range;
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join('');
}

export const SparklineChart = memo(function SparklineChart(
  { prices, percent, reference }: { reference?:number|null;prices: number[]; percent: number },
) {
  const id = useId();
  const path = useMemo(() => chartPath(prices), [prices]);
  const min=Math.min(...prices),max=Math.max(...prices);
  const y=reference!=null&&max>min?90-(reference-min)*80/(max-min):null;
  return (
    <svg className={`sparkline ${direction(percent)}`} viewBox="0 0 300 100" aria-hidden="true">
      {path && <>
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".13" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {y!=null&&y>=0&&y<=100&&<line x2="300" y1={y} y2={y} stroke="#aaa" strokeDasharray="3 3"/>}
        <path d={path + 'V100H0Z'} fill={`url(#${id})`} />
        <path d={path} fill="none" stroke="currentColor" strokeWidth="3.6"
          strokeLinejoin="round" strokeLinecap="round" />
      </>}
    </svg>
  );
});
