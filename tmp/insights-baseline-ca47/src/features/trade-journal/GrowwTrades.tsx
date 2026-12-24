import { useEffect, useState } from 'react';
import { clock, request, today, type Session } from './journal';

type OpenPosition = {
  providerId: string;
  name: string;
  quantity: number;
  entry: number | null;
  groww: { exchange: string; product: string; realizedPnl: number | null };
};
type Execution = {
  id: string;
  orderId: string;
  time: string;
  symbol: string;
  exchange: string;
  product: string;
  side: string;
  quantity: number;
  price: string;
};
type History = { stale: boolean; fills: Execution[] };

function useGroww<T>(session: Session, path: string, history = false) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const result = await request<T>(session, path, history ? {} : undefined, controller.signal);
        if (!controller.signal.aborted) {
          setData(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted && (!history || path.endsWith(today()))) {
          timer = window.setTimeout(load, history ? 60000 : 15000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [session, path, history]);
  return { data, failed };
}

export function GrowwTrades({
  session,
  date,
  openChart,
  onSync,
}: {
  session: Session;
  date: string;
  onSync?: (revision: string) => void;
  openChart?: () => void;
}) {
  const positions = useGroww<OpenPosition[]>(session, 'groww/positions');
  const history = useGroww<History>(session, 'groww/history?date=' + date, true);
  useEffect(() => {
    if (date === today() && history.data) onSync?.(JSON.stringify(history.data.fills));
  }, [date, history.data, onSync]);
  return (
    <section className="j-card j-table j-groww">
      <div className="j-line">
        <h2>Groww &middot; Open positions</h2>
        <small>Current account &middot; refreshes every 15s</small>
        {openChart && <button onClick={openChart}>View journal chart</button>}
      </div>
      {positions.failed && (
        <p role="alert">Positions unavailable or stale. Check Groww in Portfolio connections.</p>
      )}
      {!positions.data && !positions.failed && <p>Checking positions&hellip;</p>}
      {positions.data?.length === 0 && !positions.failed && <p>No open positions.</p>}
      {!!positions.data?.length && (
        <table>
          <thead>
            <tr>
              <th>Instrument</th>
              <th>Exchange</th>
              <th>Product</th>
              <th>Net units</th>
              <th>Net price (INR)</th>
              <th>Realised P&amp;L (INR)</th>
            </tr>
          </thead>
          <tbody>
            {positions.data.map((p) => (
              <tr key={p.providerId}>
                <td>{p.name}</td>
                <td>{p.groww.exchange}</td>
                <td>{p.groww.product}</td>
                <td>{p.quantity}</td>
                <td>{p.entry ?? '\u2014'}</td>
                <td>{p.groww.realizedPnl ?? '\u2014'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>Groww executions &middot; {date}</h2>
      {(history.failed || history.data?.stale) && (
        <p role="alert">Execution sync failed. Saved records may be incomplete.</p>
      )}
      {!history.data && !history.failed && <p>Loading executions&hellip;</p>}
      {history.data?.fills.length === 0 && <p>No saved executions for this date.</p>}
      {!!history.data?.fills.length && (
        <table>
          <thead>
            <tr>
              <th>Time (IST)</th>
              <th>Instrument</th>
              <th>Exchange</th>
              <th>Product</th>
              <th>Side</th>
              <th>Units</th>
              <th>Price (INR)</th>
              <th>Trade ID</th>
            </tr>
          </thead>
          <tbody>
            {history.data.fills.map((f) => (
              <tr key={f.orderId + ':' + f.id}>
                <td>{clock(f.time)}</td>
                <td>{f.symbol}</td>
                <td>{f.exchange}</td>
                <td>{f.product}</td>
                <td className={f.side === 'BUY' ? 'j-up' : 'j-down'}>{f.side}</td>
                <td>{f.quantity}</td>
                <td>{f.price}</td>
                <td>{f.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <small>
        Daily and monthly totals include matched Groww executions. Log charges and a planned stop for
        net P&amp;L and R. For missing history, use Trade Log &rarr; Import CSV.
      </small>
    </section>
  );
}
