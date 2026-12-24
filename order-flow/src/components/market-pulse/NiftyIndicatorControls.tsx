import { intervals } from '@/features/market-pulse/indicators/bookSettings';
import { Dropdown } from '@/components/common/Dropdown';
import { PriceActionSettings, TrendBadge } from './PriceActionControls';
import { keys, numbers, validNumber } from '@/features/market-pulse/indicators/price-action/settings';
import type { Trend } from '@/features/market-pulse/indicators/price-action/engine';
import { Check, Eye, EyeSlash, Function as FunctionIcon, Gear, MagnifyingGlass, X } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { indicatorDefinition, indicatorDefinitions, indicatorTitle, settingsError,
  type IndicatorDefinition, type IndicatorInstance } from '@/features/market-pulse/indicators/definitions';
import { maxPivotSets, pivotLevels, pivotSettings, pivotTimeframes, type PivotTimeframe } from '@/features/market-pulse/indicators/pivots';

export function IndicatorPicker({ instances, onAdd, onPreset, unavailable, disabled }: {
  instances: IndicatorInstance[];
  onAdd: (definition: IndicatorDefinition) => void;
  onPreset?: () => void;
  unavailable?: Partial<Record<string, string>>;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = indicatorDefinitions.filter((definition) => {
    const text = `${definition.name} ${definition.abbreviation} ${definition.aliases.join(' ')}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const count = (definition: IndicatorDefinition) => instances.filter((item) => item.definitionId === definition.id).length;
  const choose = (definition: IndicatorDefinition | undefined) => {
    if (definition && !unavailable?.[definition.id] && count(definition) < (definition.maxInstances ?? 1)) onAdd(definition);
  };
  const close = () => { setOpen(false); trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return <div className="mp-indicator-picker" ref={root} onKeyDown={(event) => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close(); }
  }}>
    <button className="mp-nifty-control" type="button" ref={trigger} aria-label="Indicators" aria-expanded={open && !disabled} disabled={disabled}
      aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => {
        setQuery(''); setSelected(0); setOpen(!open);
      }}>
      <FunctionIcon aria-hidden="true" /><span>Indicators</span>
      {!!instances.length && <span className="mp-indicator-count" aria-label={`${instances.length} applied`}>{instances.length}</span>}
    </button>
    {open && !disabled && <div id={id} className="mp-indicator-popover" role="dialog" aria-labelledby={`${id}-title`}>
      <div className="mp-indicator-heading">
        <strong id={`${id}-title`}>Indicators</strong>
        <button type="button" aria-label="Close indicators" onClick={close}><X aria-hidden="true" /></button>
      </div>
      {onPreset && <button className="mp-nifty-control mp-indicator-preset" type="button"
        onClick={() => { onPreset(); close(); }}>NIFTY intraday</button>}
      <label className="mp-indicator-search">
        <MagnifyingGlass aria-hidden="true" />
        <input ref={search} aria-label="Search indicators" placeholder="Search indicators" role="combobox"
          aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-results`}
          aria-activedescendant={matches[selected] ? `${id}-${matches[selected].id}` : undefined}
          value={query} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} onKeyDown={(event) => {
            if (!matches.length) return;
            if (event.key === 'Enter') {
              event.preventDefault(); choose(matches[selected]);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setSelected((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
            }
          }} />
      </label>
      <div id={`${id}-results`} role="listbox" aria-label="Available indicators">
        {matches.map((definition, index) => {
          const applied = count(definition);
          return <div key={definition.id} id={`${id}-${definition.id}`} role="option" aria-selected={index === selected}
            aria-disabled={Boolean(unavailable?.[definition.id]) || applied >= (definition.maxInstances ?? 1)}
            title={unavailable?.[definition.id]} className="mp-indicator-option"
            onPointerMove={() => setSelected(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(definition)}>
            <span>{definition.name}<small>{definition.abbreviation} · {definition.category && `${definition.category} · `} {definition.pane === 'price' ? 'Price overlay' : 'Lower pane'}</small></span>
            {!!applied && <span className="mp-indicator-applied" aria-label={`${applied} applied`}>
              {applied > 1 && applied}<Check aria-hidden="true" />
            </span>}
          </div>;
        })}
      </div>
      {!matches.length && <p className="mp-indicator-empty" role="status">No matching indicators.</p>}
    </div>}
  </div>;
}

export function IndicatorLegend({ instance, onChange, onRemove, valueRef, trend }: {
  trend?: Trend;
  instance: IndicatorInstance;
  onChange: (instance: IndicatorInstance) => void;
  onRemove: () => void;
  valueRef: (output: number, node: HTMLOutputElement | null) => void;
}) {
  const id = useId();
  const definition = indicatorDefinition(instance.definitionId)!;
  const title = indicatorTitle(definition, instance);
  const [editing, setEditing] = useState(false);
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const [color, setColor] = useState(instance.color);
  const [fill, setFill] = useState(instance.fill ?? false);
  const [pivot, setPivot] = useState(() => pivotSettings(instance.pivot));
  const [book, setBook] = useState(instance.book);
  const [action, setAction] = useState(instance.priceAction);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setEditing(false); trigger.current?.focus(); };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (book && instance.book) {
      onChange({ ...instance, book: { ...book, collapsed: instance.book.collapsed } });
      close();
      return;
    }
    if (action) {
      const invalid = keys(numbers).find(key => !validNumber(key, action[key]));
      if (invalid) {
        const [label, , min, max, decimal] = numbers[invalid];
        setError(`${label} must be ${decimal ? 'a number' : 'a whole number'} from ${min} to ${max}.`);
        return;
      }
      onChange({ ...instance, priceAction: action });
      close();
      return;
    }
    const period = Number(parameters.period ?? instance.period);
    const settings = Object.fromEntries(Object.entries(parameters).filter(([id]) => id !== 'period')
      .map(([id, value]) => [id, Number(value)]));
    const invalid = settingsError(definition, period, settings);
    if (invalid) { setError(invalid); return; }
    onChange({ ...instance, period, color, ...(Object.keys(settings).length && { settings }),
      ...(definition.bandFill && { fill }), ...(definition.pivot && { pivot }) });
    close();
  };

  return <div className="mp-indicator-legend" data-hidden={!instance.visible} role="group" aria-label={title}>
    <span>{title}{definition.source && ` · ${definition.source}`}</span>
    {instance.visible && instance.priceAction?.badge && <TrendBadge options={instance.priceAction} trend={trend} />}
    {definition.outputs.map(({ label, color }, index) => <span key={label} className="mp-indicator-value">
      {definition.outputs.length > 1 && <small>{label}</small>}
      <output aria-label={`${title}${definition.outputs.length > 1 ? ` ${label}` : ''} value`} aria-live="off"
        ref={(node) => valueRef(index, node)} style={{ color: color ?? instance.color }}>—</output>
      {definition.id === 'atr' && <small>pts</small>}
    </span>)}
    <button type="button" aria-label={`${title} settings`} title="Settings" aria-haspopup="dialog" aria-expanded={editing}
      ref={trigger} onClick={() => {
        setParameters(Object.fromEntries(definition.parameters.map(({ id, default: fallback }) =>
          [id, String(id === 'period' ? instance.period : instance.settings?.[id] ?? fallback)])));
        setBook(instance.book);
        setAction(instance.priceAction);
        setColor(instance.color); setFill(instance.fill ?? false);
        if (definition.pivot) setPivot(pivotSettings(instance.pivot));
        setError(undefined); setEditing(!editing);
      }}><Gear aria-hidden="true" /></button>
    <button type="button" aria-label={`${instance.visible ? 'Hide' : 'Show'} ${title}`} title={instance.visible ? 'Hide' : 'Show'}
      onClick={() => onChange({ ...instance, visible: !instance.visible })}>
      {instance.visible ? <Eye aria-hidden="true" /> : <EyeSlash aria-hidden="true" />}
    </button>
    <button type="button" aria-label={`Remove ${title}`} title="Remove" onClick={onRemove}><X aria-hidden="true" /></button>
    {editing && <form className={`mp-indicator-popover mp-indicator-settings${book ? ' mp-book-settings' : action ? ' mp-pa-settings' : definition.pivot ? ' mp-pivot-settings' : ''}`}
      role="dialog" aria-labelledby={`${id}-heading`}
      onSubmit={save} noValidate onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); close(); }
      }}>
      <div className="mp-indicator-heading">
        <strong id={`${id}-heading`}>{title} settings</strong>
        <button type="button" aria-label="Close settings" onClick={close}><X aria-hidden="true" /></button>
      </div>
      {definition.pivot && <label>Pivot timeframe
        <Dropdown className="mp-nifty-control" value={pivot.timeframe}
          onChange={(event) => setPivot({ ...pivot, timeframe: event.target.value as PivotTimeframe })}>
          {pivotTimeframes.map((timeframe) => <option key={timeframe}>{timeframe}</option>)}
        </Dropdown>
      </label>}
      {definition.parameters.map((parameter, index) => <label key={parameter.id}>{parameter.label}
        <input type="number" min={parameter.decimal ? 0 : 1} max={definition.pivot ? maxPivotSets : undefined}
          step={parameter.decimal ? 'any' : 1}
          value={parameters[parameter.id] ?? ''} autoFocus={index === 0}
          onChange={(event) => { setParameters({ ...parameters, [parameter.id]: event.target.value }); setError(undefined); }} />
      </label>)}
      {error && <small role="alert">{error}</small>}
      {book ? <>
        {([['heatmap', 'Heatmap'], ['profile', 'Depth profile'], ['walls', 'Liquidity walls'],
          ['imbalance', 'Imbalance pane']] as const).map(([key, label]) =>
          <label key={key}>{label}<input type="checkbox" checked={book[key]}
            onChange={event => setBook({ ...book, [key]: event.target.checked })} /></label>)}
        {([['intensity', 'Intensity'], ['threshold', 'Wall share of side']] as const).map(([key, label]) =>
          <label key={key}>{label} {book[key]}%<input type="range" min={1} max={100} value={book[key]}
            onChange={event => setBook({ ...book, [key]: Number(event.target.value) })} /></label>)}
        <label>Snapshot interval
          <Dropdown className="mp-nifty-control" value={book.seconds}
            onChange={event => setBook({ ...book, seconds: Number(event.target.value) })}>
            {intervals.map(seconds => <option key={seconds} value={seconds}>{seconds}s</option>)}
          </Dropdown>
        </label>
        <button className="mp-nifty-control" type="submit">Apply</button>
      </> : action ? <PriceActionSettings value={action} change={next => { setAction(next); setError(undefined); }} cancel={close} /> : <>
      <label>Color <input type="color" value={color} autoFocus={!definition.parameters.length}
        onChange={(event) => setColor(event.target.value)} /></label>
      {definition.bandFill && <label>Band fill <input type="checkbox" checked={fill} onChange={(event) => setFill(event.target.checked)} /></label>}
      {definition.pivot && <>
        <label>Line width
          <Dropdown className="mp-nifty-control" value={pivot.width} onChange={(event) => setPivot({ ...pivot, width: Number(event.target.value) })}>
            {[1, 2, 3, 4].map((width) => <option key={width}>{width}</option>)}
          </Dropdown>
        </label>
        <label>Show level names <input type="checkbox" checked={pivot.labels}
          onChange={(event) => setPivot({ ...pivot, labels: event.target.checked })} /></label>
        <label>Show prices <input type="checkbox" checked={pivot.prices}
          onChange={(event) => setPivot({ ...pivot, prices: event.target.checked })} /></label>
        <fieldset className="mp-pivot-level-settings"><legend>Levels</legend>
          {pivotLevels.map((level) => <label key={level}>
            <input type="checkbox" checked={pivot.levels.includes(level)} onChange={(event) => {
              const levels = new Set(pivot.levels);
              if (event.target.checked) levels.add(level);
              else levels.delete(level);
              setPivot({ ...pivot, levels: pivotLevels.filter((key) => levels.has(key)) });
            }} />{level}
          </label>)}
        </fieldset>
      </>}
      <button className="mp-nifty-control" type="submit">Apply</button>
      </>}
    </form>}
  </div>;
}
