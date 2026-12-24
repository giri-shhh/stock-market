import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { DashboardHeightHandle, DashboardResizeHandle } from './DashboardHeightHandle';

const maxExtraHeight = 420;

export function NiftyAnalysis({ children, overview, options }: {
  children: ReactNode; overview: RefObject<HTMLDivElement | null>;
  options: (widened: boolean) => ReactNode;
}) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [fittedHeight, setFittedHeight] = useState(0);
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const [widthAdjustment, setWidthAdjustment] = useState(0);
  const extraHeight = manualHeight ?? fittedHeight;
  const heightLimit = Math.max(maxExtraHeight, fittedHeight, extraHeight);

  useLayoutEffect(() => {
    const cards = row.current;
    const chartView = cards?.querySelector<HTMLElement>('.mp-chart-workspace-view');
    const resizeHandle = handle.current;
    const overviewRow = overview.current;
    if (!cards || !resizeHandle || !overviewRow) return;

    const measure = () => {
      if (chartView?.dataset.expanded === 'true') return;
      if (Number(getComputedStyle(cards).getPropertyValue('--mp-card-rows')) > 1) {
        setFittedHeight(0);
        return;
      }
      // The handle moves one pixel per extra pixel in side-by-side layouts.
      const appliedHeight = parseFloat(cards.style.getPropertyValue('--mp-nifty-extra-height'));
      const compactBottom = resizeHandle.getBoundingClientRect().bottom + window.scrollY - appliedHeight;
      setFittedHeight(Math.max(0, Math.floor(document.documentElement.clientHeight - compactBottom)));
    };

    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(overviewRow);
    observer?.observe(cards);
    if (chartView) observer?.observe(chartView);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [overview]);

  return <div id={id} ref={row} className="mp-row mp-nifty-analysis"
    style={{
      '--mp-nifty-extra-height': `${extraHeight}px`,
      '--mp-nifty-width-adjustment': `${widthAdjustment}%`,
    } as CSSProperties}>
    {children}
    {options(widthAdjustment < 0)}
    <DashboardResizeHandle vertical controls={id} label="Resize chart and options widths"
      min={-15} max={15} value={widthAdjustment} onChange={setWidthAdjustment}
      valueText={widthAdjustment === 0 ? 'Default split' : `Chart ${Math.abs(widthAdjustment)} percentage points ${widthAdjustment > 0 ? 'wider' : 'narrower'}`} />
    <DashboardHeightHandle ref={handle} controls={id} label="Resize chart and options cards" height={extraHeight}
      max={heightLimit} zeroLabel="Compact height" onHeightChange={setManualHeight} />
  </div>;
}
