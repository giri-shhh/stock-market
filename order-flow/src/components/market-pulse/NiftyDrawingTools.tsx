import { Check, Crosshair, Cursor, Eraser, Eye, LineSegment, LockSimple, MagnetStraight,
  PaintBrush, Plus, Rectangle, Ruler, SlidersHorizontal, TextT, Trash, TrendDown, TrendUp } from '@phosphor-icons/react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useOutsideDismiss } from '@/components/common/useOutsideDismiss';
import { canUseDrawingTool, defaultDrawingFlags, type DrawingFlags, type DrawingTool } from './niftyTrendLines';
import { positionNames } from './niftyPositions';
import { lineShortcuts, lineTools, type LineTool } from './niftyLineTools';

const cursors = { Cross: Plus, Dot: Crosshair, Arrow: Cursor };
export type CursorMode = keyof typeof cursors;
const cursorTools = { ...cursors, Eraser };
function lineIcon(path: string, anchors: [number, number][], detail?: ReactNode) {
  return function LineIcon({ className }: { className?: string }) {
    return <svg className={className} aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />{detail}
      {anchors.map(([x, y]) => <circle key={x} cx={x} cy={y} r="2" />)}
    </svg>;
  };
}
const placementTools = {
  trend: { Icon: LineSegment, name: 'Trend Line' },
  ray: { Icon: lineIcon('M5 19 11 13 M14 10 22 2', [[3.5, 20.5], [12.5, 11.5]]), name: 'Ray' },
  infoLine: { Icon: lineIcon('M5 19 19 5', [[3.5, 20.5], [20.5, 3.5]],
    <rect x="14" y="15" width="9" height="7" rx="2" />), name: 'Info Line' },
  extendedLine: { Icon: lineIcon('M1 23 6.5 17.5 M9.5 14.5 14.5 9.5 M17.5 6.5 23 1', [[8, 16], [16, 8]]), name: 'Extended Line' },
  trendAngle: { Icon: lineIcon('M5 19 19 5 M6 20.5H22 M10 14A9 9 0 0 1 13 20.5', [[3.5, 20.5], [20.5, 3.5]]), name: 'Trend Angle' },
  horizontalLine: { Icon: lineIcon('M1 12H10 M14 12H23', [[12, 12]]), name: 'Horizontal Line' },
  horizontalRay: { Icon: lineIcon('M5 12H23', [[3, 12]]), name: 'Horizontal Ray' },
  verticalLine: { Icon: lineIcon('M12 1V10 M12 14V23', [[12, 12]]), name: 'Vertical Line' },
  crossLine: { Icon: lineIcon('M1 12H10 M14 12H23 M12 1V10 M12 14V23', [[12, 12]]), name: 'Cross Line' },
  ruler: { Icon: Ruler, name: 'Ruler' },
  fibonacci: { Icon: SlidersHorizontal, name: 'Fibonacci Retracement' },
  long: { Icon: TrendUp, name: positionNames.long }, short: { Icon: TrendDown, name: positionNames.short },
  rectangle: { Icon: Rectangle, name: 'Rectangle' },
  brush: { Icon: PaintBrush, name: 'Brush' },
  text: { Icon: TextT, name: 'Text' },
} as const;
const flyouts = {
  lines: { name: 'Lines', Icon: LineSegment, tools: lineTools },
  fibonacci: { name: 'Fibonacci tools', Icon: SlidersHorizontal, tools: ['fibonacci'] },
  shapes: { name: 'Shapes', Icon: PaintBrush, tools: ['brush', 'rectangle'] },
  positions: { name: 'Positions', Icon: TrendUp, tools: ['long', 'short'] },
} as const;
type Flyout = keyof typeof flyouts;
type ToolMenu = 'cursor' | Flyout | `compact-${Flyout}`;
const flyoutIds = Object.keys(flyouts) as Flyout[];

interface DrawingControls {
  mode: CursorMode; tool: DrawingTool; onChange: (mode: CursorMode) => void; onTool: (tool: DrawingTool) => void;
  flags: DrawingFlags; selected: boolean; onFlagsChange: (flags: DrawingFlags) => void; onDelete: () => void;
  magnet: boolean; onMagnetChange: (enabled: boolean) => void;
}

export function NiftyDrawingTools({ controls }: { controls?: DrawingControls }) {
  const { mode = 'Cross', tool = 'cursor', flags = defaultDrawingFlags, selected = false, magnet = false } = controls ?? {};
  const id = useId();
  const rail = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lines = useRef<HTMLButtonElement>(null);
  const positions = useRef<HTMLButtonElement>(null);
  const shapes = useRef<HTMLButtonElement>(null);
  const fibonacci = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<ToolMenu | null>(null);
  const flyoutTriggers = { lines, positions, shapes, fibonacci };
  const flyout = flyoutIds.find((id) => open === id || open === `compact-${id}`);
  const anchor = flyout && open === flyout ? flyoutTriggers[flyout] : trigger;
  const activeCursor = tool === 'eraser' ? 'Eraser' : mode;
  const ModeIcon = cursorTools[activeCursor];
  const placement = tool !== 'cursor' && tool !== 'eraser' ? placementTools[tool] : undefined;
  const close = (restoreFocus = true) => {
    setOpen(null);
    if (restoreFocus) anchor.current?.focus({ preventScroll: true });
  };
  const triggers = [trigger, ...Object.values(flyoutTriggers)];
  useOutsideDismiss(open !== null, menu, () => setOpen(null), { triggers });

  useLayoutEffect(() => {
    const popup = menu.current;
    const buttonElement = anchor.current;
    const toolbar = rail.current;
    if (!open || !popup || !buttonElement || !toolbar) return;
    if (popup.showPopover && !popup.matches(':popover-open')) popup.showPopover();
    const position = () => {
      const edge = 8;
      const gap = 4;
      const { clientWidth, clientHeight } = document.documentElement;
      const button = buttonElement.getBoundingClientRect();
      const tools = toolbar.getBoundingClientRect();
      if (tools.width && !button.width) { setOpen(null); return; }
      const sideways = getComputedStyle(toolbar).flexDirection === 'column';
      const below = clientHeight - button.bottom - gap - edge;
      const above = button.top - gap - edge;
      const placeAbove = !sideways && below < popup.scrollHeight && above > below;
      const available = sideways ? clientHeight - edge * 2 : placeAbove ? above : below;
      popup.style.maxHeight = `${Math.max(0, available)}px`;
      const { width, height } = popup.getBoundingClientRect();
      const left = sideways ? tools.right + gap : button.left;
      const top = sideways ? button.top : placeAbove ? button.top - gap - height : button.bottom + gap;
      popup.style.left = `${Math.max(edge, Math.min(left, clientWidth - width - edge))}px`;
      popup.style.top = `${Math.max(edge, Math.min(top, clientHeight - height - edge))}px`;
    };
    position();
    (popup.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? popup.querySelector('button'))
      ?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : undefined;
    observer?.observe(toolbar);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [anchor, open]);

  const cursorOpen = open === 'cursor' || Boolean(open?.startsWith('compact-'));
  const allowed = (next: DrawingTool) => Boolean(controls) && canUseDrawingTool(next, flags);
  const launch = (next: DrawingTool) => {
    if (!allowed(next)) return;
    close(false);
    controls?.onTool(next);
  };
  const directControl = (next: 'text' | 'ruler', compact: boolean) => {
    const { Icon, name } = placementTools[next];
    return <button type="button" role={compact ? 'menuitem' : undefined} tabIndex={compact ? -1 : undefined}
      aria-label={name} title={name} data-active={tool === next} aria-disabled={!allowed(next) || undefined}
      onClick={() => launch(next)}>
      <Icon aria-hidden="true" />{compact && <span>{name}</span>}
    </button>;
  };
  const magnetControl = (compact = false) => (
    <button type="button" role={compact ? 'menuitemcheckbox' : undefined} tabIndex={compact ? -1 : undefined}
      aria-label="Magnet" title="Magnet" aria-pressed={compact ? undefined : magnet} aria-checked={compact ? magnet : undefined}
      disabled={!controls} onClick={() => { controls?.onMagnetChange(!magnet); if (compact) close(); }}>
      <MagnetStraight className="mp-nifty-magnet-icon" aria-hidden="true" />{compact && <span>Magnet</span>}
    </button>
  );
  const management = (compact = false) => {
    const actions = [
      { Icon: Eye, label: flags.hidden ? 'Show drawings' : 'Hide drawings', checked: flags.hidden,
        run: () => controls?.onFlagsChange({ ...flags, hidden: !flags.hidden }) },
      { Icon: LockSimple, label: flags.locked ? 'Unlock drawings' : 'Lock drawings', checked: flags.locked,
        run: () => controls?.onFlagsChange({ ...flags, locked: !flags.locked }) },
      { Icon: Trash, label: 'Delete selected drawing', disabled: !selected || !allowed('eraser'), run: () => controls?.onDelete() },
    ];
    return <div className="mp-nifty-tools-group" role="group" aria-label="Manage drawings">
      {actions.map(({ Icon, label, checked, disabled, run }, index) => <button key={index} type="button"
        role={compact ? checked === undefined ? 'menuitem' : 'menuitemcheckbox' : undefined}
        tabIndex={compact ? -1 : undefined} aria-label={label} title={label}
        disabled={!controls} aria-disabled={disabled || undefined}
        aria-pressed={compact ? undefined : checked} aria-checked={compact ? checked : undefined}
        onClick={() => { if (!disabled) { run(); if (compact) close(); } }}>
        <Icon aria-hidden="true" />{compact && <span>{label}</span>}
      </button>)}
    </div>;
  };
  const menuKeys = (event: KeyboardEvent<HTMLButtonElement>, next: ToolMenu, expanded: boolean) => {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(next);
    }
  };
  const flyoutControl = (key: Flyout, compact = false) => {
    const { name, tools } = flyouts[key];
    const active = tools.some((choice) => choice === tool);
    const Icon = (key === 'lines' || key === 'positions') && active && placement ? placement.Icon : flyouts[key].Icon;
    const expanded = open === key;
    const enabled = tools.some(allowed);
    return <button key={key} ref={compact ? undefined : flyoutTriggers[key]} type="button" title={name}
      role={compact ? 'menuitem' : undefined} tabIndex={compact ? -1 : undefined}
      aria-label={active && !compact ? `${name}, ${placement?.name} active` : name} data-active={active}
      aria-haspopup="menu" aria-expanded={compact ? undefined : expanded} aria-controls={expanded ? id : undefined}
      aria-disabled={!enabled || undefined}
      onClick={() => { if (expanded) close(); else if (enabled) setOpen(compact ? `compact-${key}` : key); }}
      onKeyDown={compact ? undefined : (event) => { if (enabled || expanded) menuKeys(event, key, expanded); }}>
      <Icon aria-hidden="true" />{compact && <span>{name}</span>}
    </button>;
  };
  const drawingCommands = (compact: boolean) => <>
    {flyoutControl('lines', compact)}
    {flyoutControl('fibonacci', compact)}
    {flyoutControl('shapes', compact)}
    {directControl('text', compact)}
    {flyoutControl('positions', compact)}
    {directControl('ruler', compact)}
    {magnetControl(compact)}
  </>;
  return <div className="mp-nifty-tools" ref={rail} role="group" aria-label="Drawing tools">
    <button className="mp-nifty-cursor-trigger" ref={trigger} type="button" title={`Cursor: ${activeCursor}`}
      disabled={!controls} data-active={Boolean(controls) && !placement}
      aria-haspopup="menu" aria-expanded={cursorOpen} aria-controls={cursorOpen ? id : undefined}
      onClick={() => { if (cursorOpen) close(); else setOpen('cursor'); }}
      onKeyDown={(event) => menuKeys(event, 'cursor', cursorOpen)}>
      <ModeIcon className={placement ? 'mp-nifty-tools-desktop' : undefined} aria-hidden="true" />
      {placement && <placement.Icon className="mp-nifty-tools-compact" aria-hidden="true" />}
      <span className="mp-nifty-tools-compact">Drawing tools</span>
      {placement && <span className="mp-sr-only mp-nifty-tools-compact">{placement.name} active</span>}
      <span className="mp-sr-only">Cursor: {activeCursor}</span>
    </button>
    <div className="mp-nifty-tools-scroll">
      {drawingCommands(false)}
      {management()}
    </div>
    {open && <div id={id} className="mp-nifty-tools-menu" ref={menu} role="menu" data-flyout={flyout}
      aria-label={flyout ? flyouts[flyout].name : 'Drawing tools'}
      popover={typeof HTMLElement.prototype.showPopover === 'function' ? 'manual' : undefined}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)
          && !triggers.some(({ current }) => current === event.relatedTarget)) setOpen(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
          .filter((item) => getComputedStyle(item.closest('.mp-nifty-tools-compact') ?? item).display !== 'none');
        const index = items.findIndex((item) => item === event.target);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      {flyout === 'lines' && <div className="mp-lines-title" aria-hidden="true">Lines</div>}
      {open === 'cursor' ? <>{(Object.keys(cursorTools) as (keyof typeof cursorTools)[]).map((name) => {
        const Icon = cursorTools[name];
        return <button key={name} type="button" role="menuitemradio" tabIndex={-1} aria-checked={name === activeCursor}
          aria-disabled={name === 'Eraser' && !allowed('eraser') || undefined}
          onClick={() => { if (name === 'Eraser') launch('eraser'); else { controls?.onChange(name); close(); } }}>
          <Icon aria-hidden="true" />
          <span>{name}</span>
          {name === activeCursor && <Check aria-hidden="true" />}
        </button>;
      })}
      <div className="mp-nifty-tools-compact" role="group" aria-label="Drawing commands">
        {management(true)}
        {drawingCommands(true)}
      </div></> : flyout && flyouts[flyout].tools.map((next) => {
        const { Icon, name } = placementTools[next];
        const shortcut = flyout === 'lines' ? lineShortcuts[next as LineTool] : undefined;
        return <button key={next} type="button" role="menuitem" tabIndex={-1} data-active={tool === next}
          aria-keyshortcuts={shortcut && `Alt+${shortcut}`}
          aria-disabled={!allowed(next) || undefined} onClick={() => launch(next)}>
          <Icon aria-hidden="true" /><span>{name}</span>
          {shortcut && <kbd aria-hidden="true">Alt + {shortcut}</kbd>}
        </button>;
      })}
    </div>}
  </div>;
}
