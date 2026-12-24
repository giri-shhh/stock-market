import { Dropdown } from '@/components/common/Dropdown';
import { useRef, useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { request, type Fields, type Page, type Position, type Session, type Trade } from './journal';

type Input = { position: Position; fields: Fields };
export const header =
  'position,id,symbol,broker,exchange,segment,key,underlying,expiry,time,units,price,brokerage,taxes,other';
function charge(s: string) {
  if (!s.trim()) return null;
  if (!/^\d+(\.\d{1,8})?$/.test(s)) throw Error('Invalid price or charge');
  return Number(s);
}
export function parseCsv(text: string) {
  const [columns, ...lines] = text.trim().split(/\r?\n/);
  if (columns !== header || !lines.length || lines.length > 5000)
    throw Error('Use the displayed header and 1–5000 executions.');
  const groups = new Map<string, Input>(),
    ids = new Set<string>();
  lines.forEach((line, i) => {
    const cells = line.split(',').map((v) => v.trim());
    const [
      group,
      id,
      symbol,
      broker,
      exchange,
      segment,
      key,
      underlying,
      expiry,
      time,
      units,
      price,
      brokerage,
      taxes,
      other,
    ] = cells;
    const error = 'Invalid or duplicate execution on line ' + (i + 2);
    if (
      cells.length !== 15 ||
      !group ||
      !id ||
      !symbol ||
      !broker ||
      !Number.isInteger(+units) ||
      !+units ||
      !charge(price) ||
      ids.has(broker + ':' + id) ||
      !/(Z|[+-]\d\d:\d\d)$/.test(time)
    )
      throw Error(error);
    ids.add(broker + ':' + id);
    const meta = { symbol, broker, exchange, segment, key, underlying, expiry: expiry || null };
    const input = groups.get(group) ?? { position: { ...meta, fills: [] }, fields: {} };
    if (Object.entries(meta).some(([k, v]) => input.position[k as keyof Position] !== v)) throw Error(error);
    input.position.fills.push({
      id,
      time: new Date(time).toISOString(),
      units: +units,
      price: +price,
      brokerage: charge(brokerage),
      taxes: charge(taxes),
      other: charge(other),
    });
    groups.set(group, input);
  });
  for (const {
    position: { fills },
  } of groups.values()) {
    fills.sort((a, b) => a.time.localeCompare(b.time));
  }
  return [...groups.values()];
}

export function TradeEntry({
  date,
  session,
  go,
  refresh,
  imports = false,
}: Page & { refresh: () => void; imports?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Input[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState('');
  async function save(form: HTMLFormElement) {
    setBusy(true);
    try {
      const values = Object.fromEntries(new FormData(form)) as Fields;
      let batch = preview;
      if (!imports) {
        const {
          symbol,
          broker,
          exchange,
          segment,
          key,
          underlying,
          expiry,
          entry,
          exit,
          units,
          price,
          close,
          quantity,
          direction,
          brokerage,
          taxes,
          other,
          setup,
          strategy,
          stop,
          target,
        } = values;
        const timestamp = (s: string) => new Date(s + ':00+05:30').toISOString();
        if (!!exit !== !!close || +quantity > +units || (!exit && quantity))
          throw Error('Check exit time, price and quantity.');
        const fees = { brokerage: charge(brokerage), taxes: charge(taxes), other: charge(other) };
        const zero = { brokerage: 0, taxes: 0, other: 0 };
        const fills = [
          { id, time: timestamp(entry), price: +price, units: +units * +direction, ...(exit ? zero : fees) },
        ];
        if (exit)
          fills.push({
            id: id + '-exit',
            time: timestamp(exit),
            price: +close,
            units: -(+quantity || +units) * +direction,
            ...fees,
          });
        batch = [
          {
            position: { symbol, broker, exchange, segment, key, underlying, expiry: expiry || null, fills },
            fields: { setup, strategy, stop, target },
          },
        ];
      }
      const result = await request<{ keys: string[]; duplicates: number }>(session, 'import', batch);
      if (result.duplicates) window.alert(result.duplicates + ' duplicate positions skipped');
      dialog.current?.close();
      form.reset();
      setPreview([]);
      refresh();
      if (!imports && result.keys.length)
        go(values.exit.slice(0, 10) || values.entry.slice(0, 10), result.keys[0]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="j-link"
        onClick={() => {
          setId(crypto.randomUUID());
          setError('');
          dialog.current?.showModal();
        }}
      >
        {imports ? (
          'Import CSV'
        ) : (
          <>
            <Plus /> Add trade
          </>
        )}
      </button>
      <dialog ref={dialog} aria-label={imports ? 'Import CSV' : 'Add trade'}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget);
          }}
        >
          <h2>{imports ? 'Import executions' : 'Add trade · INR · IST'}</h2>
          {imports ? (
            <>
              <p>
                One row per execution, positive units for buys and negative for sells. Use ISO timestamps with
                offset. Use one position ID per instrument sequence. Reversals are split at zero balance. No
                embedded commas.
              </p>
              <code>{header}</code>
              <input
                type="file"
                accept=".csv"
                required
                onChange={async (e) => {
                  setPreview([]);
                  setError('');
                  try {
                    const file = e.target.files?.[0];
                    if (file) setPreview(parseCsv(await file.text()));
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
              />
              <p>{preview.length} execution groups</p>
              {preview.map(({ position: p }) => (
                <p key={p.fills[0].id}>
                  {p.symbol} · {p.broker} · {p.fills.map((f) => f.units + ' @ ' + f.price).join(', ')}
                </p>
              ))}
            </>
          ) : (
            <>
              <p>
                Enter executed units, not lots. Leave unknown costs blank. For partial exits enter only costs
                attributable to the realized portion.
              </p>
              <div className="j-form">
                <label>
                  Direction
                  <Dropdown name="direction">
                    <option value="1">Long</option>
                    <option value="-1">Short</option>
                  </Dropdown>
                </label>
                {Object.entries({
                  symbol: 'Instrument',
                  broker: 'Broker',
                  exchange: 'Exchange',
                  segment: 'Segment',
                  key: 'Exact Upstox instrument key',
                  underlying: 'Underlying key for expired options',
                  expiry: 'Derivative expiry',
                  entry: 'Entry time',
                  price: 'Entry price',
                  units: 'Executed units',
                  exit: 'Exit time',
                  close: 'Exit price',
                  quantity: 'Exit units (default all)',
                  brokerage: 'Brokerage',
                  taxes: 'Taxes',
                  other: 'Other charges',
                  stop: 'Planned stop',
                  target: 'Planned target',
                  setup: 'Setup',
                  strategy: 'Strategy',
                }).map(([name, title]) => {
                  const whole = ['quantity', 'units'].includes(name);
                  const type =
                    whole || ['price', 'close', 'brokerage', 'taxes', 'other', 'stop', 'target'].includes(name)
                      ? 'number'
                      : name === 'expiry'
                        ? 'date'
                        : ['entry', 'exit'].includes(name)
                          ? 'datetime-local'
                          : 'text';
                  return (
                    <label key={name}>
                      {title}
                      <input
                        name={name}
                        type={type}
                        min={whole ? 1 : type === 'number' ? 0 : undefined}
                        step={whole ? 1 : 'any'}
                        required={['symbol', 'broker', 'exchange', 'segment', 'entry', 'price', 'units'].includes(
                          name,
                        )}
                        defaultValue={
                          (
                            {
                              entry: date + 'T09:15',
                              exchange: 'NSE',
                              segment: 'EQ',
                              broker: session.account.split(':')[0],
                            } as Fields
                          )[name]
                        }
                        readOnly={name === 'broker' && session.account !== 'Manual'}
                      />
                    </label>
                  );
                })}
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="pf-button pf-button--primary" disabled={busy || (imports && !preview.length)}>
              {busy ? 'Saving…' : imports ? 'Confirm import' : 'Save trade'}
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}

export function AddExecution({ trade, session, done }: { trade: Trade; session: Session; done: () => void }) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const balance = trade.position.fills.reduce((total, f) => total + f.units, 0);
  if (!balance) return null;
  async function save(form: HTMLFormElement) {
    const data = Object.fromEntries(new FormData(form)) as Fields;
    setSaving(true);
    try {
      const fill = {
        id,
        time: new Date(data.time + ':00+05:30').toISOString(),
        units: Number(data.units),
        price: Number(data.price),
        brokerage: charge(data.brokerage),
        taxes: charge(data.taxes),
        other: charge(data.other),
      };
      await request(session, 'execution', { key: trade.key, version: trade.version, fill });
      done();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <h2>Record execution</h2>
      <p>
        Balance {balance} units. Use positive units for buys and negative for sells. Enter charges for this fill
        only.
      </p>
      <div className="j-form">
        <label>
          Execution time ? IST
          <input type="datetime-local" required name="time" />
        </label>
        {['units', 'price', 'brokerage', 'taxes', 'other'].map((name) => (
          <label key={name}>
            {name}
            <input
              name={name}
              type="number"
              min={name === 'units' ? undefined : 0}
              step={name === 'units' ? 1 : 'any'}
              required={name === 'price' || name === 'units'}
            />
          </label>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <button disabled={saving}>Save execution</button>
    </form>
  );
}
