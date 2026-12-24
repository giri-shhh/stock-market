import { Check, Crosshair, Cursor, Eraser, Eye, LineSegment, LockSimple, MagnetStraight,
  PaintBrush, Plus, Rectangle, Ruler, SlidersHorizontal, TextT, Trash, TrendDown, TrendUp } from '@phosphor-icons/react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useOutsideDismiss } from '@/components/common/useOutsideDismiss';
import { canUseDrawingTool, defaultDrawingFlags, type DrawingFlags, type DrawingTool } from './niftyTrendLines';
import { positionNames } from './niftyPositions';

const cursors = { Cross: Plus, Dot: Crosshair, Arrow: Cursor };
export type CursorMode = keyof typeof cursors;
const cursorTools = { ...cursors, Eraser };
const placementTools = {
  trend: { Icon: LineSegment, name: 'Trend Line' }, ruler: { Icon: Ruler, name: 'Ruler' },
  fibonacci: { Icon: SlidersHorizontal, name: 'Fibonacci Retracement' },
  long: { Icon: TrendUp, name: positionNames.long }, short: { Icon: TrendDown, name: positionNames.short },
  rectangle: { Icon: Rectangle, name: 'Rectangle' },
  brush: { Icon: PaintBrush, name: 'Brush' },
  text: { Icon: TextT, name: 'Text' },
} as const;
const flyouts = {
  lines: { name: 'Lines', Icon: LineSegment, tools: ['trend'] },
  fibonacci: { name: 'Fibonacci tools', Icon: SlidersHorizontal, tools: ['fibonacci'] },
  shapes: { name: 'Shapes', Icon: PaintBrush, tools: ['brush', 'rectangle'] },
  measure: { name: 'Measure', Icon: Ruler, tools: ['ruler', 'long', 'short'] },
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
  const measure = useRef<HTMLButtonElement>(null);
  const shapes = useRef<HTMLButtonElement>(null);
  const fibonacci = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<ToolMenu | null>(null);
  const flyoutTriggers = { lines, measure, shapes, fibonacci };
  const flyout = flyoutIds.find((id) => open === id || open === `compact-${id}`);
  const anchor = flyout && open === flyout ? flyoutTriggers[flyout] : trigger;
  const activeCursor = tool === 'eraser' ? 'Eraser' : mode;
  const ModeIcon = cursorTools[activeCursor];
  const placement = tool !== 'cursor' && tool !== 'eraser' ? placementTools[tool] : undefined;
  const close = (restoreFocus = true) => {
    setOpen(null);
    if (restoreFocus) anchor.current?.focus({ preventScroll: true });
  };
  const triggers = [trigger, lines, measure, shapes, fibonacci];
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
  const textControl = (compact = false) => (
    <button type="button" role={compact ? 'menuitem' : undefined} tabIndex={compact ? -1 : undefined}
      aria-label="Text" title="Text" data-active={tool === 'text'} aria-disabled={!allowed('text') || undefined}
      onClick={() => launch('text')}>
      <TextT aria-hidden="true" />{compact && <span>Text</span>}
    </button>
  );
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
    const { Icon, name, tools } = flyouts[key];
    const active = tools.some((choice) => choice === tool);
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
      {flyoutControl('lines')}
      {flyoutControl('fibonacci')}
      {flyoutControl('shapes')}
      {textControl()}
      {flyoutControl('measure')}
      {magnetControl()}
      {management()}
    </div>
    {open && <div id={id} className="mp-nifty-tools-menu" ref={menu} role="menu"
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
        {flyoutIds.map((key) => flyoutControl(key, true))}
        {textControl(true)}
        {magnetControl(true)}
      </div></> : flyout && flyouts[flyout].tools.map((next) => {
        const { Icon, name } = placementTools[next];
        return <button key={next} type="button" role="menuitem" tabIndex={-1} data-active={tool === next}
          aria-disabled={!allowed(next) || undefined} onClick={() => launch(next)}>
          <Icon aria-hidden="true" /><span>{name}</span>
        </button>;
      })}
    </div>}
  </div>;
}
