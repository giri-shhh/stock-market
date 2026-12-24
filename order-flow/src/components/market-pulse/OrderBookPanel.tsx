import { memo, useSyncExternalStore } from 'react';
import { CaretDoubleLeft, CaretDoubleRight } from '@phosphor-icons/react';
import { summarize, type Book, type BookFeed, type Level } from '@/features/market-pulse/orderBook';
import { formatValue } from '@/features/market-pulse/marketFormat';

function CumulativeDepth({ book }: { book: Book }) {
  const { bids, asks } = summarize(book);
  const peak = Math.max(bids, asks);
  const low = book.bids.at(-1)?.price ?? book.asks[0].price;
  const high = book.asks.at(-1)?.price ?? book.bids[0].price;
  const x = (price: number) => high > low ? 200 * (price - low) / (high - low) : 100;
  function path(levels: Level[], edge: number) {
    if (!levels.length) return;
    let sum = 0;
    return `M${x(levels[0].price)} 64` + levels.map(({ price, quantity }) => {
      sum += quantity;
      return ` H${x(price)} V${64 - 60 * sum / peak}`;
    }).join('') + ` H${edge} V64 Z`;
  }
  return <figure>
    <figcaption>Cumulative depth</figcaption>
    <svg viewBox="0 0 200 66" role="img" aria-label="Cumulative quantity by price">
      <path className="mp-book-bid" d={path(book.bids, 0)} />
      <path className="mp-book-ask" d={path(book.asks, 200)} />
    </svg>
    <div><span>{low}</span><span>{high}</span></div>
  </figure>;
}

function Ladder({ book, precision }: { book: Book; precision: number }) {
  const { bids, asks, bid, ask, spread, midpoint, imbalance } = summarize(book);
  const price = (value?: number, digits = precision) => value == null ? '—' : formatValue(value, digits);
  const peak = Math.max(...book.bids.concat(book.asks).map(row => row.quantity));
  const rows = (levels: Level[], side: 'ask' | 'bid') => levels.map((level, index) =>
    <div key={index} className={`mp-book-row mp-book-${side}`}>
      <i style={{ width: `${100 * level.quantity / peak}%` }} />
      <span>{price(level.price)}</span><span>{formatValue(level.quantity, 0)}</span>
    </div>);
  return <>
    <div className="mp-book-pair"><span>Best bid<b className="mp-book-bid">{price(bid)}</b></span>
      <span>Best ask<b className="mp-book-ask">{price(ask)}</b></span></div>
    <div className="mp-book-pair"><span>Spread<b>{price(spread)}</b></span>
      <span>Midpoint<b>{price(midpoint, precision + 1)}</b></span></div>
    <div className="mp-book-head"><span>Price</span><span>Quantity</span></div>
    {rows([...book.asks].reverse(), 'ask')}
    <div className="mp-book-divider" />
    {rows(book.bids, 'bid')}
    <div className="mp-book-pair"><span>Total bid<b className="mp-book-bid">{formatValue(bids, 0)}</b></span>
      <span>Total ask<b className="mp-book-ask">{formatValue(asks, 0)}</b></span></div>
    {imbalance != null && <>
      <div className="mp-book-ratio"><i style={{ width: `${50 * (1 + imbalance)}%` }} /></div>
      <div className="mp-book-head">Imbalance <b className={imbalance >= 0 ? 'mp-book-bid' : 'mp-book-ask'}>
        {imbalance > 0 ? '+' : ''}{(100 * imbalance).toFixed(1)}%</b></div>
      <CumulativeDepth book={book} />
    </>}
  </>;
}

export const OrderBookPanel = memo(function OrderBookPanel({ feed, collapsed, toggle, precision }: {
  feed: BookFeed; collapsed: boolean; toggle: () => void; precision: number;
}) {
  const { status, book, historyFailed } = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  const timestamp = book?.timestamp;
  return <aside className="mp-book" data-collapsed={collapsed} aria-label="Order book depth">
    <button type="button" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand order book' : 'Collapse order book'} onClick={toggle}>
      {collapsed ? <CaretDoubleLeft /> : <CaretDoubleRight />} Order Book
      <small data-live={status === 'Live'}>{status}</small>
    </button>
    {!collapsed && <div className="mp-book-content">
      {timestamp && <time dateTime={new Date(timestamp).toISOString()}>{new Date(timestamp).toLocaleString('en-GB',
        { timeZone: 'Asia/Kolkata', hour12: false })} IST</time>}
      {status === 'Unsupported' && <p>Depth is unsupported for this instrument.</p>}
      {historyFailed && <p>Depth history unavailable</p>}
      {book && (book.bids.length || book.asks.length ? <Ladder book={book} precision={precision} /> : <p>No resting orders reported.</p>)}
    </div>}
  </aside>;
});
