import { Dropdown } from '@/components/common/Dropdown';
import { Stack } from '@phosphor-icons/react';
import { useState } from 'react';
import { niftyScope, type IndexScope, parseFutures, useIndexResource, type Depth } from '@/features/market-pulse/indexDataService';
import { formatValue, istDate, nseCashClose, quoteTime } from '@/features/market-pulse/marketFormat';
import { useFuturesDepth } from '@/features/market-pulse/useFuturesDepth';
import { Panel, PanelFeedback } from './Panel';

type Level = Depth['bids'][number];
const price = (value?: number) => value === undefined ? '—' : formatValue(value, 2);

function sortedLevels(levels: Level[] | undefined, direction: 1 | -1) {
  return (levels ?? []).filter(({ price, quantity }) => price > 0 && quantity > 0)
    .sort((a, b) => direction * (a.price - b.price)).slice(0, 5);
}

function DepthQuantity({ level, max, side }: { level?: Level; max: number; side: 'bid' | 'ask' }) {
  return <td><span className="mp-depth-quantity" data-side={side}>
    {level && <i aria-hidden="true" style={{ inlineSize: `${level.quantity / max * 100}%` }} />}
    <span>{level ? formatValue(level.quantity, 0) : '—'}</span>
  </span></td>;
}

function FuturesOrderBook({ contract, now, marketClosed, scope }: { scope: IndexScope; contract: string; now: number; marketClosed: boolean }) {
  const { book, loading, closed, live, reconnecting } = useFuturesDepth(contract, marketClosed, now, scope);
  const bids = sortedLevels(book?.bids, -1);
  const asks = sortedLevels(book?.asks, 1);
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const spread = bestBid === undefined || bestAsk === undefined ? '—' : `${price(bestAsk - bestBid)} pts`;
  const rows = Math.max(bids.length, asks.length);
  const max = Math.max(0, ...[...bids, ...asks].map(({ quantity }) => quantity));
  const status = closed ? 'Market closed' : reconnecting ? 'Reconnecting' : live ? 'Live' : 'Snapshot';
  const timestamp = book?.timestamp;
  return <>
    <dl className="mp-depth-summary">
      <div><dt>Best Bid</dt><dd className="mp-up">{price(bestBid)}</dd></div>
      <div><dt>Spread</dt><dd>{spread}</dd></div>
      <div><dt>Best Ask</dt><dd className="mp-down">{price(bestAsk)}</dd></div>
    </dl>
    {rows ? <div className="mp-depth-body">
      <table aria-label="Futures order book">
        <colgroup><col className="mp-depth-qty-col" /><col /><col /><col className="mp-depth-qty-col" /></colgroup>
        <thead><tr>
          <th scope="col">Bid qty <small>(units)</small></th><th scope="col">Bid price</th>
          <th scope="col">Ask price</th><th scope="col">Ask qty <small>(units)</small></th>
        </tr></thead>
        <tbody>{Array.from({ length: rows }, (_, index) => <tr key={index}>
          <DepthQuantity level={bids[index]} max={max} side="bid" />
          <td>{price(bids[index]?.price)}</td><td>{price(asks[index]?.price)}</td>
          <DepthQuantity level={asks[index]} max={max} side="ask" />
        </tr>)}</tbody>
      </table>
      <p className="mp-insight-status mp-depth-status">
        <span>{status}</span>
        {!live && <span>Last snapshot {timestamp != null
          ? <time dateTime={new Date(timestamp).toISOString()}>{quoteTime(new Date(timestamp).toISOString(), now)}</time>
          : '—'}</span>}
      </p>
    </div> : <PanelFeedback>{loading ? 'Loading market depth…' : 'Market depth unavailable.'}</PanelFeedback>}
  </>;
}

export function FuturesMarketDepth({ now, marketClosed, scope = niftyScope, historical }: {
  now: number; marketClosed: boolean; scope?: IndexScope; historical?: boolean;
}) {
  const [selection, setSelection] = useState('');
  const futures = useIndexResource(scope.futuresDepth ? `/${scope.id}/futures` : null, parseFutures, 60_000);
  const contracts = (futures.value ?? []).filter(({ expiry }) => expiry >= istDate.format(now) && now < nseCashClose(expiry))
    .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.key.localeCompare(b.key));
  const selected = contracts.find(({ key }) => key === selection) ?? contracts[0];
  const control = contracts.length > 1
    ? <Dropdown className="mp-depth-contract" aria-label="Futures contract" value={selected?.key}
      onChange={(event) => setSelection(event.target.value)}>
      {contracts.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
    </Dropdown>
    : selected && <span className="mp-insight-label">{selected.label}</span>;
  return <Panel title={historical ? 'Futures Market Depth · Latest' : 'Futures Market Depth'} icon={<Stack weight="duotone" />} className="mp-futures-depth"
    accessory={control} busy={futures.loading}>
    {selected ? <FuturesOrderBook key={scope.id + selected.key} scope={scope} contract={selected.key} now={now} marketClosed={marketClosed} />
      : <PanelFeedback retry={futures.failed ? futures.retry : undefined}>
        {futures.loading ? `Loading ${scope.label} futures…` : `Futures depth unavailable for ${scope.label}.`}
      </PanelFeedback>}
  </Panel>;
}
