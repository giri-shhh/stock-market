import { SquaresFour } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { chartLayouts, type ChartLayout, type ChartSync } from '@/features/market-pulse/chartWorkspace';

const templates = Object.keys(chartLayouts) as ChartLayout[];
const syncControls = [
  ['crosshair', 'Crosshair', 'Show the cursor on matching bars in visible charts.'],
  ['interval', 'Interval', 'Apply interval changes to visible charts that support them.'],
  ['symbol', 'Symbol', 'Apply the next instrument selection to populated visible charts.'],
  ['dateRange', 'Date range', 'Share the visible time window when you pan or zoom.'],
] as const;

export function ChartLayoutPicker({ layout, onLayout, trigger, optionsPreset, onOptions, sync, symbolLocked, sharedSelection, onSync }: {
  layout: ChartLayout; onLayout: (layout: ChartLayout) => void; trigger: RefObject<HTMLButtonElement | null>;
  optionsPreset: boolean; onOptions?: () => void; sharedSelection?: boolean;
  sync: ChartSync; symbolLocked: boolean; onSync: (flag: keyof ChartSync, enabled: boolean) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    selected.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <div ref={root} className="mp-chart-layout-picker" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={(event) => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      close();
    } else if (event.target === trigger.current && event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
    }
  }}>
    <button ref={trigger} className="mp-nifty-control mp-chart-layout-trigger" type="button"
      aria-label="Layout" title="Layout" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>
      <SquaresFour size={16} aria-hidden="true" />
    </button>
    {open && <div className="mp-chart-layout-popover" id={id} role="dialog" aria-label="Chart layout"
      onKeyDown={(event) => {
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = buttons.findIndex((button) => button === event.target);
        const direction = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (index < 0 || direction === undefined) return;
        event.preventDefault();
        buttons[(index + direction + buttons.length) % buttons.length].focus();
      }}>
      {templates.map((template) => <button className="mp-chart-layout-option" key={template} type="button"
        ref={!optionsPreset && template === layout ? selected : undefined} aria-pressed={!optionsPreset && template === layout} onClick={() => {
          close();
          onLayout(template);
        }}>
        <span className="mp-chart-layout-preview" data-layout={template} aria-hidden="true">
          {Array.from({ length: chartLayouts[template].count }, (_, index) => <span key={index} />)}
        </span>
        {chartLayouts[template].label}
      </button>)}
      {onOptions && <button className="mp-chart-layout-option" type="button" ref={optionsPreset ? selected : undefined}
        aria-pressed={optionsPreset} onClick={() => { close(); onOptions(); }}>
        <span className="mp-chart-layout-preview" data-layout="three" aria-hidden="true"><span /><span /><span /></span>
        NIFTY Options
      </button>}
      <fieldset className="mp-chart-layout-sync">
        <legend>Sync charts</legend>
        {syncControls.filter(([flag]) => flag !== 'symbol' || !sharedSelection).map(([flag, label, description]) => <div key={flag}>
          <label>
            <input type="checkbox" checked={sync[flag]} disabled={flag === 'symbol' && symbolLocked}
              aria-describedby={`${id}-${flag}`} onChange={(event) => onSync(flag, event.target.checked)} />
            {label}
          </label>
          <span id={`${id}-${flag}`} className={flag === 'symbol' && symbolLocked ? 'mp-chart-sync-note' : 'mp-sr-only'}>
            {flag === 'symbol' && symbolLocked ? 'NIFTY Options uses distinct instruments for its call and put charts.' : description}
          </span>
        </div>)}
      </fieldset>
    </div>}
  </div>;
}
