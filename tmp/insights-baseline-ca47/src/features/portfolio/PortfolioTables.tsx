import { Dropdown } from '@/components/common/Dropdown';
import { CaretDown, CaretRight, CheckCircle, MagnifyingGlass } from '@phosphor-icons/react';
import { Fragment, useState } from 'react';
import { IndianStockMark, SymbolMark } from '@/components/common/SymbolMark';
import { MarketLink } from '@/components/chrome/MarketLink';
import { stockByIsin, stockUrl, useStockCatalog, type StockListing } from '@/features/market-pulse/stockDataService';
import { addDecimals, amount, assetLabels, changeClass, compareDecimal, divideDecimal, freshnessLabels, scopeLabels, timestamp,
  type Asset, type Broker, type Connection, type Holding, type Position, type Quote, type Summary } from './portfolioApi';

const swatches: Record<Asset, string> = {
  INDIAN_STOCK: 'blue', MUTUAL_FUND: 'green', US_STOCK: 'lime', CRYPTO_SPOT: 'orange', COMMODITY_ETF: 'gold',
};
const accountColors = { GROWW: 'green', INDMONEY: 'blue', COINDCX: 'orange', UPSTOX: 'purple' };
const signs = { GROWW: 'G', INDMONEY: 'I', COINDCX: 'C', UPSTOX: 'U' };
const brokerLabels: Record<Broker, string> = { GROWW: 'Groww', INDMONEY: 'INDmoney / INDstocks', COINDCX: 'CoinDCX', UPSTOX: 'Upstox' };

export function AssetName({ holding }: { holding: Holding }) {
  const { asset, instrumentId, name } = holding;
  const initial = asset === 'CRYPTO_SPOT' && instrumentId === 'CRYPTO:BTC' ? '₿' : name[0];
  const indianSecurity = asset === 'INDIAN_STOCK' || asset === 'COMMODITY_ETF';
  return <span className="pf-identity">
    <span className={`pf-avatar pf-avatar--${swatches[asset]}`} aria-hidden="true">
      {indianSecurity ? <IndianStockMark symbol={name} isin={instrumentId} />
        : asset === 'US_STOCK' ? <SymbolMark symbol={name} fallback={initial} contained showTitle={false} /> : initial}
    </span><strong>{name}</strong>
  </span>;
}

function pnlLabel(row: Holding) {
  if (row.dayPnl === null || row.value === null) return null;
  const base = Number(row.value) - Number(row.dayPnl);
  if (base <= 0) return null;
  const percent = Number(row.dayPnl) / base * 100;
  return `${percent >= 0 ? '+' : '−'}${Math.abs(percent).toFixed(2)}%`;
}

export function HoldingsPreview({ holdings }: { holdings: Holding[] }) {
  const rows = [...holdings].sort((a, b) => compareDecimal(b.value ?? '-1', a.value ?? '-1')).slice(0, 5);
  return <section className="pf-panel pf-holdings-preview">
    <h2>Holdings</h2>
    {!rows.length ? <p className="pf-empty">No holdings available. Import a statement or sync a connected account.</p> :
      <div className="pf-scroll">
        <table className="pf-table pf-preview-table" aria-label="Largest holdings">
          <thead><tr><th>Asset</th><th className="pf-custody-preview">Account</th><th>Value (INR)</th><th>Day P&amp;L</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <td><AssetName holding={row} /></td><td className="pf-custody-preview">{row.account}</td>
            <td>{amount(row.value, 'INR')}</td><td className={changeClass(row.dayPnl)}>{amount(row.dayPnl, 'INR', true)}
              {pnlLabel(row) && <span className="pf-pnl-percent"> ({pnlLabel(row)})</span>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}

type HoldingTotal = 'value' | 'dayPnl' | 'investedValue' | 'unrealizedPnl';
type Group = {
  id: string; rows: Holding[]; quantity: string; value: string | null; pnl: string | null;
  invested: string | null; unrealized: string | null; cost: string | null;
};
type SortKey = 'name' | 'value' | 'quantity' | 'pnl';
function total(rows: Holding[], key: HoldingTotal) {
  const values = rows.flatMap((row) => row[key] === null ? [] : [row[key]]);
  return values.length ? addDecimals(values) : null;
}

function grouped(rows: Holding[]): Group[] {
  const groups = new Map<string, Holding[]>();
  for (const row of rows) {
    const key = row.asset === 'INDIAN_STOCK' || row.asset === 'US_STOCK' || row.asset === 'COMMODITY_ETF'
      ? `${row.asset}|${row.instrumentId}` : row.id;
    const entries = groups.get(key) ?? [];
    entries.push(row);
    groups.set(key, entries);
  }
  return [...groups].map(([id, rows]) => {
    const quantity = addDecimals(rows.map((row) => row.quantity));
    const invested = total(rows, 'investedValue');
    const first = rows[0];
    const cost = rows.every((row) => row.cost === first.cost && row.currency === first.currency) ? first.cost
      : invested !== null && compareDecimal(quantity, '0') > 0
        && rows.every((row) => row.currency === 'INR' && row.investedValue !== null)
        ? divideDecimal(invested, quantity, 8) : null;
    return { id, rows, quantity, invested, cost, value: total(rows, 'value'), pnl: total(rows, 'dayPnl'),
      unrealized: total(rows, 'unrealizedPnl') };
  });
}

function quoteDetail(quote: Quote | null, date = false) {
  return quote ? `${quote.source} · ${timestamp(quote.at, date)}` : 'Unavailable';
}

function HoldingDetails({ row, stock }: { row: Holding; stock?: StockListing }) {
  return <dl className="pf-details">
    {stock && <div><dt>Stock details</dt><dd><MarketLink href={stockUrl(stock.id)}>
      {stock.symbol} ({stock.exchange})
    </MarketLink></dd></div>}
    <div><dt>Custody</dt><dd>{row.accountId}{row.folio && ` · ${row.folio}`}</dd></div>
    <div><dt>Native currency</dt><dd>{row.currency}</dd></div>
    <div><dt>{row.asset === 'MUTUAL_FUND' ? 'NAV date' : 'Quote time'}</dt>
      <dd>{quoteDetail(row.price, row.asset === 'MUTUAL_FUND')}</dd></div>
    <div><dt>FX to INR</dt><dd>{row.currency === 'INR' ? 'INR' : row.fx
      ? `${amount(row.fx.value)} · ${quoteDetail(row.fx)}` : 'Unavailable'}</dd></div>
    {row.native && <>
      <div><dt>Broker price</dt><dd>{amount(row.native.broker?.value ?? null, 'USD')}</dd></div>
      <div><dt>Alpaca value</dt><dd>{amount(row.native.usd, 'USD')}</dd></div>
      <div><dt>Unrealized P&amp;L</dt><dd>{amount(row.native.pnl, 'USD', true)}</dd></div>
      <div><dt>Day P&amp;L</dt><dd>{amount(row.native.day, 'USD', true)}
        {row.native.percent != null && ' (' + row.native.percent.toFixed(2) + '%)'}</dd></div>
    </>}
    <div><dt>Cost per unit</dt><dd>{row.cost === null ? 'Unavailable' : amount(row.cost, row.currency, false, 8)}</dd></div>
    <div><dt>Pledged units</dt><dd>{amount(row.groww ? row.groww.pledge : row.pledgedQuantity)}</dd></div>
    {row.groww && <>
      <div><dt>Demat locked</dt><dd>{amount(row.groww.dematLocked)}</dd></div>
      <div><dt>Groww locked</dt><dd>{amount(row.groww.growwLocked)}</dd></div>
      <div><dt>Repledged</dt><dd>{amount(row.groww.repledge)}</dd></div>
      <div><dt>T1 quantity</dt><dd>{amount(row.groww.t1)}</dd></div>
      <div><dt>Demat free</dt><dd>{amount(row.groww.dematFree)}</dd></div>
      <div><dt>Corporate action additional</dt><dd>{amount(row.groww.corporateActionAdditional)}</dd></div>
      <div><dt>Active demat transfer</dt><dd>{amount(row.groww.activeDematTransfer)}</dd></div>
    </>}
    <div><dt>Snapshot</dt><dd>{row.source} · {timestamp(row.asOf)}</dd></div>
  </dl>;
}

function HoldingTotalCell({ rows, field, value, signed = false }: {
  rows: Holding[]; field: HoldingTotal; value: string | null; signed?: boolean;
}) {
  return <td className={signed ? changeClass(value) : undefined}>{amount(value, 'INR', signed)}
    {value !== null && rows.some((row) => row[field] === null) && <small>Partial</small>}</td>;
}

function quoteSource(rows: Holding[]) {
  const sources = new Set(rows.flatMap((row) => row.price ? [row.price.source] : []));
  return sources.size ? [...sources].join(' · ') : null;
}

export function HoldingsTable({ holdings, connections }: { holdings: Holding[]; connections: Connection[] }) {
  const [query, setQuery] = useState('');
  const [account, setAccount] = useState('');
  const [broker, setBroker] = useState<Broker | ''>('');
  const [asset, setAsset] = useState<Asset | ''>('');
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'value', descending: true });
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const accounts = new Map(holdings.map((row) => [row.accountId, row.account]));
  for (const connection of connections) {
    if (connection.accountId) accounts.set(connection.accountId, connection.label);
  }
  const activeConnections = connections.filter((connection) => (!broker || connection.provider === broker)
    && (!account || connection.accountId === account));
  const brokerHoldings = holdings.filter((row) => (!account || row.accountId === account)
    && (!broker || row.accountId.startsWith(broker + ':')));
  const queryText = query.trim().toLowerCase();
  const filtered = brokerHoldings.filter((row) => (!asset || row.asset === asset)
    && [row.name, row.instrumentId, row.folio].some((value) => value?.toLowerCase().includes(queryText)));
  const rows = grouped(filtered);
  const indianEquity = (row: Holding) => row.asset === 'INDIAN_STOCK' || row.asset === 'COMMODITY_ETF';
  const stocks = useStockCatalog(rows.some(group => open.has(group.id) && indianEquity(group.rows[0])));
  const quoteCount = filtered.filter((row) => row.price !== null).length;
  const empty = brokerHoldings.length || queryText || asset ? 'No holdings match these filters.'
    : confirmedEmpty(activeConnections, 'EQUITIES') ? 'The synced holdings are empty.' : 'No holdings available.';
  rows.sort((a, b) => {
    const direction = sort.descending ? -1 : 1;
    if (sort.key === 'name') return direction * a.rows[0].name.localeCompare(b.rows[0].name);
    const x = a[sort.key];
    const y = b[sort.key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return direction * compareDecimal(x, y);
  });
  const column = (key: SortKey, label: string) => <th aria-sort={sort.key === key
    ? sort.descending ? 'descending' : 'ascending' : undefined}>
    <button className="pf-sort" type="button" onClick={() => setSort({
      key, descending: sort.key === key ? !sort.descending : key !== 'name',
    })}>{label}{sort.key === key && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}</button>
  </th>;
  const toggle = (id: string) => setOpen((previous) => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <section className="pf-panel">
    <div className="pf-panel-head"><h2>Holdings</h2>{rows.length > 0 && <span className="pf-muted">
      {quoteCount} of {filtered.length} account holdings priced{quoteCount < filtered.length && ' · Partial market value'}
    </span>}</div>
    <div className="pf-filters">
      <label className="pf-search"><MagnifyingGlass aria-hidden="true" /><input aria-label="Search holdings" placeholder="Search instrument or ISIN"
        value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <Dropdown aria-label="Filter by broker" value={broker} onChange={(event) => {
        setBroker(event.target.value as Broker | '');
        setAccount('');
      }}>
        <option value="">All brokers</option>
        {Object.entries(brokerLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </Dropdown>
      <Dropdown aria-label="Filter by account" value={account} onChange={(event) => setAccount(event.target.value)}>
        <option value="">All accounts</option>
        {[...accounts].filter(([id]) => !broker || id.startsWith(broker + ':'))
          .map(([id, name]) => <option key={id} value={id}>{name} · {id.split(':')[1]}</option>)}
      </Dropdown>
      <Dropdown aria-label="Filter by asset class" value={asset} onChange={(event) => setAsset(event.target.value as Asset | '')}>
        <option value="">All asset classes</option>
        {Object.entries(assetLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </Dropdown>
    </div>
    <GrowwSyncStatus connections={activeConnections} scope="EQUITIES" includeUnconfigured={broker === 'GROWW'} />
    {!rows.length ? <p className="pf-empty">{empty}</p> :
      <div className="pf-scroll" tabIndex={0} role="region" aria-label="Holdings table">
        <table className="pf-table pf-full-table">
          <thead><tr>{column('name', 'Instrument')}<th>Asset class</th><th>Broker</th>{column('quantity', 'Quantity')}
            <th>Average price</th><th>LTP / NAV</th><th>Invested (INR)</th>{column('value', 'Market value (INR)')}
            <th>Unrealized P&amp;L (INR)</th>{column('pnl', 'Day P&L')}<th>Quote freshness</th></tr></thead>
          <tbody>{rows.map((group) => {
            const row = group.rows[0];
            const multi = group.rows.length > 1;
            const commonPrice = group.rows.every((entry) => entry.price?.value === row.price?.value && entry.currency === row.currency);
            const source = quoteSource(group.rows);
            const expanded = open.has(group.id);
            const stock = expanded && indianEquity(row) ? stockByIsin(stocks.value, row.instrumentId) : undefined;
            return <Fragment key={group.id}>
              <tr>
                <td><button className="pf-expand" type="button" aria-expanded={expanded} aria-label={`${row.name} details`}
                  onClick={() => toggle(group.id)}>
                  {expanded ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}<AssetName holding={row} />
                </button></td>
                <td>{assetLabels[row.asset]}</td><td>{multi ? `${group.rows.length} accounts` : row.account}</td>
                <td>{amount(group.quantity)}</td><td>{amount(group.cost, row.currency, false, 8)}</td>
                <td>{commonPrice ? amount(row.price?.value ?? null, row.currency, false, 8) : 'Varies'}</td>
                <HoldingTotalCell rows={group.rows} field="investedValue" value={group.invested} />
                <HoldingTotalCell rows={group.rows} field="value" value={group.value} />
                <HoldingTotalCell rows={group.rows} field="unrealizedPnl" value={group.unrealized} signed />
                <HoldingTotalCell rows={group.rows} field="dayPnl" value={group.pnl} signed />
                <td title={commonPrice ? quoteDetail(row.price) : undefined}>
                  {group.rows.every((entry) => entry.freshness === row.freshness) ? freshnessLabels[row.freshness] : 'Mixed'}
                  {source && <small>{source}</small>}
                </td>
              </tr>
              {expanded && group.rows.map((entry) => <Fragment key={entry.id}>
                {multi && <tr className="pf-account-row"><td>{entry.account} · {entry.accountId.split(':')[1]}</td>
                  <td>{assetLabels[entry.asset]}</td><td>{entry.source}</td><td>{amount(entry.quantity)}</td>
                  <td>{amount(entry.cost, entry.currency, false, 8)}</td>
                  <td>{amount(entry.price?.value ?? null, entry.currency, false, 8)}</td>
                  <td>{amount(entry.investedValue, 'INR')}</td><td>{amount(entry.value, 'INR')}</td>
                  <td className={changeClass(entry.unrealizedPnl)}>{amount(entry.unrealizedPnl, 'INR', true)}</td>
                  <td className={changeClass(entry.dayPnl)}>{amount(entry.dayPnl, 'INR', true)}</td>
                  <td>{freshnessLabels[entry.freshness]}</td></tr>}
                <tr className="pf-detail-row"><td colSpan={11}><HoldingDetails row={entry} stock={stock} /></td></tr>
              </Fragment>)}
            </Fragment>;
          })}</tbody>
        </table>
      </div>}
  </section>;
}

function positionQuantity(row: Position) {
  return `${amount(row.quantity)} ${row.unit === 'LOTS' ? Number(row.quantity) === 1 ? 'lot' : 'lots' : 'units'}`;
}

export function PositionsPreview({ positions }: { positions: Position[] }) {
  return <section className="pf-panel pf-positions-preview">
    <h2>Open positions</h2>
    {!positions.length ? <p className="pf-empty">No open positions reported.</p> :
      <ul className="pf-position-list">{[...positions].sort((a, b) => compareDecimal(b.exposure ?? '-1', a.exposure ?? '-1'))
        .slice(0, 3).map((row) => <li key={row.id}>
          <strong>{row.contract}</strong><span className={`pf-side pf-side--${row.side.toLowerCase()}`}>{row.side}</span>
          <span>{positionQuantity(row)}</span><strong className={changeClass(row.pnl)}>{amount(row.pnl, row.currency, true)}</strong>
        </li>)}</ul>}
  </section>;
}

const segmentLabels: Record<string, string> = { EQUITY: 'Equity', INDEX: 'Index', MCX: 'MCX', CRYPTO: 'Crypto', OTHER: 'Other' };
const contractLabels: Record<string, string> = { CASH: 'Cash', OPTION: 'Option', FUTURE: 'Future', PERPETUAL: 'Perpetual', UNKNOWN: 'Unclassified' };

export function PositionsTable({ positions, summary, connections }: {
  positions: Position[]; summary: Summary; connections: Connection[];
}) {
  return <section className="pf-panel">
    <div className="pf-panel-head"><h2>Open positions</h2>{summary.exposurePartial && <span className="pf-flag">Partial coverage</span>}</div>
    <GrowwSyncStatus connections={connections} scope="POSITIONS" />
    <div className="pf-position-totals">
      <div><span>Derivatives notional</span><strong>{amount(summary.exposure, 'INR')}</strong></div>
      <div><span>Option premium value</span><strong>{amount(summary.optionPremium, 'INR')}</strong></div>
      <div><span>Cash position market value</span><strong>{amount(summary.positionMarketValue, 'INR')}</strong></div>
    </div>
    {!positions.length ? <p className="pf-empty">{confirmedEmpty(connections, 'POSITIONS') || !summary.exposurePartial
      ? 'No open positions in synced accounts.' : 'No positions available.'}</p> :
      <div className="pf-scroll" tabIndex={0} role="region" aria-label="Open positions table">
        <table className="pf-table pf-positions-table">
          <thead><tr>{['Broker', 'Contract', 'Expiry', 'Side', 'Quantity', 'Entry', 'Mark', 'Margin', 'Notional (INR)',
            'Premium / market value (INR)', 'P&L'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{positions.map((row) => <tr key={row.id}>
            <td>{row.account}</td><td><strong>{row.contract}</strong>
              <small>{row.groww ? [row.groww.exchange, row.groww.segment, row.groww.product].join(' · ')
                : `${segmentLabels[row.segment]} · ${contractLabels[row.type]}`}</small></td>
            <td>{row.expiry ? timestamp(row.expiry, true) : '—'}</td>
            <td><span className={`pf-side pf-side--${row.side.toLowerCase()}`}>{row.side}</span></td>
            <td title={row.multiplier ? `Price multiplier: ${row.multiplier}` : 'Price multiplier unavailable'}>{positionQuantity(row)}</td>
            <td>{amount(row.entry, row.currency, false, 8)}</td>
            <td title={`${quoteDetail(row.mark)} · FX: ${quoteDetail(row.fx)}`}>{amount(row.mark?.value ?? null, row.currency, false, 8)}
              <small>{freshnessLabels[row.freshness]}</small></td>
            <td>{amount(row.margin, row.currency)}</td>
            <td>{amount(row.exposure, 'INR')}</td>
            <td>{amount(row.premium ?? row.marketValue, 'INR')}</td>
            <td className={changeClass(row.groww ? row.groww.realizedPnl : row.pnl)}>
              {amount(row.groww ? row.groww.realizedPnl : row.pnl, row.currency, true)}
              {row.groww?.realizedPnl != null && <small>Realized · Groww</small>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}

const good = (scope: Connection['scopes'][number]) => scope.status.startsWith('Synced') || scope.status.startsWith('Statement imported');
type ScopeStatus = Connection['scopes'][number];
const failed = (scope: ScopeStatus) => Boolean(scope.failure) || scope.status === 'Failed';
const retained = (scope: ScopeStatus) => scope.lastSuccess && (failed(scope)
  || scope.status === 'Stale' || scope.status === 'Credentials required');

function confirmedEmpty(connections: Connection[], scope: ScopeStatus['scope']) {
  const scopes = connections.filter((connection) => connection.accountId)
    .flatMap((connection) => connection.scopes.filter((entry) => entry.scope === scope
      && (entry.method === 'Broker API' || entry.method === 'Demo')));
  return scopes.length > 0 && scopes.every((entry) => entry.status === 'Synced · empty');
}

function syncLabel(scope: ScopeStatus) {
  if (scope.failure === 'ACCESS') return 'Groww denied access';
  if (scope.status === 'Synced') return 'Last synced';
  if (scope.status === 'Synced · empty') return 'Last synced · Empty';
  if (scope.status === 'Failed') return 'Sync failed';
  return scope.status;
}

const failureDetails = {
  RECONNECT: 'Update the Groww access token in Trading.',
  AUTHORIZATION: 'Check the Groww credentials in Trading and approve the key in Groww Cloud if prompted. Then retry.',
  ACCESS: 'Check that the Groww account has an active Trading API subscription and portfolio API access.',
  NETWORK: 'Groww could not be reached or returned a temporary error.',
  RATE_LIMIT: 'Groww rate limit reached.',
  INVALID_RESPONSE: 'Groww returned an invalid portfolio response.',
};

function GrowwSyncStatus({ connections, scope, includeUnconfigured = false }: {
  connections: Connection[]; scope: ScopeStatus['scope']; includeUnconfigured?: boolean;
}) {
  return connections.filter((connection) => connection.provider === 'GROWW' && (connection.accountId || includeUnconfigured))
    .map((connection) => {
      const status = connection.scopes.find((entry) => entry.scope === scope && entry.method === 'Broker API');
      if (!status) return null;
      return <p className="pf-connection-meta" key={connection.accountId ?? connection.provider}>
        <strong>Groww{connection.custody && ` · ${connection.custody}`}</strong>
        {' · '}{syncLabel(status)}
        {retained(status) ? ` · Showing prior snapshot from ${timestamp(status.lastSuccess)}`
          : status.lastSuccess && ` · ${timestamp(status.lastSuccess)}`}
      </p>;
    });
}

function BrokerName({ connection }: { connection: Connection }) {
  return <span className="pf-identity"><span className={`pf-avatar pf-avatar--${accountColors[connection.provider]}`} aria-hidden="true">
    {signs[connection.provider]}</span><strong>{connection.label}</strong></span>;
}

export function ConnectionsPreview({ connections }: { connections: Connection[] }) {
  return <section className="pf-panel pf-connections-preview">
    <h2>Connected accounts</h2>
    <ul className="pf-connection-list">{connections.map((connection) => {
      const scopes = connection.scopes;
      const last = scopes.flatMap((scope) => good(scope) && scope.method === 'Broker API' && scope.lastSuccess
        ? [scope.lastSuccess] : []).sort().at(-1);
      const state = scopes.some((scope) => scope.status === 'Reconnect required') ? 'Reconnect required'
        : scopes.some((scope) => scope.failure === 'AUTHORIZATION') ? 'Groww authorization required'
        : scopes.some((scope) => scope.failure === 'ACCESS') ? 'Groww denied access'
        : scopes.some(failed) ? 'Sync failed'
        : scopes.some((scope) => scope.status === 'Stale' || scope.status === 'Statement is stale') ? 'Stale'
          : scopes.some((scope) => scope.status.startsWith('Statement imported')) ? 'Statement imported'
            : scopes.some(good) ? 'Last synced' : connection.refreshable ? 'Ready to sync' : 'Setup required';
      return <li key={connection.accountId ?? connection.provider}>
        <BrokerName connection={connection} /><span className="pf-connection-state">
          {(state === 'Last synced' || state === 'Statement imported') && <CheckCircle weight="fill" aria-hidden="true" />}
          {state}{state === 'Last synced' && last && ` · ${timestamp(last)}`}
        </span>
      </li>;
    })}</ul>
  </section>;
}

export function ConnectionsTable({ connections, syncing, refresh, connectIndmoney, authorization, authorizing, checkConnection }: {
  connections: Connection[]; syncing: boolean; refresh: (account: string) => void;
  connectIndmoney: (account: string) => void; authorization: { account: string; url: string } | null;
  authorizing: boolean; checkConnection: () => void;
}) {
  return <div className="pf-connections-grid">{connections.map((connection) => {
    const account = connection.accountId;
    const reconnect = connection.indmoneyUs === 'CONNECTED'
      && connection.scopes.some((scope) => scope.scope === 'US_EQUITIES' && scope.status === 'Failed');
    const canAuthorize = connection.indmoneyUs === 'CONSENT_REQUIRED' || reconnect;
    const last = connection.scopes.filter((scope) => scope.method !== 'CSV statement')
      .flatMap((scope) => scope.lastSuccess ? [scope.lastSuccess] : []).sort().at(-1);
    return <section className="pf-panel" key={connection.accountId ?? connection.provider}>
      <div className="pf-panel-head"><h2><BrokerName connection={connection} /></h2>
        <div className="pf-actions">
          {connection.refreshable && account && <button type="button" className="pf-button" disabled={syncing}
            onClick={() => refresh(account)}>Refresh account</button>}
          {account && canAuthorize && <button type="button" className="pf-button"
            disabled={authorizing} onClick={() => connectIndmoney(account)}>
            {reconnect ? 'Reconnect US stocks' : 'Connect US stocks'}
          </button>}
        </div>
      </div>
      {authorization && authorization.account === account && canAuthorize &&
        <div className="pf-actions pf-connection-meta">
          <a className="pf-button pf-button--primary" href={authorization.url} target="_blank" rel="noopener noreferrer">
            Continue on INDmoney
          </a>
          <button type="button" className="pf-button" onClick={checkConnection}>Check connection</button>
        </div>}
      <p className="pf-connection-meta">{connection.custody && `Custody: ${connection.custody} · `}Last synced {timestamp(last ?? null)}</p>
      <div className="pf-scroll" tabIndex={0} role="region" aria-label={`${connection.label} coverage`}>
        <table className="pf-table pf-scope-table">
          <thead><tr><th>Data scope</th><th>Method</th><th>Status</th><th>Last synced</th><th>Last attempt</th></tr></thead>
          <tbody>{connection.scopes.map((scope) => <tr key={`${scope.scope}-${scope.method}-${scope.status}`}>
            <td>{scopeLabels[scope.scope]}</td><td>{scope.method}</td>
            <td className={good(scope) ? 'pf-up' : failed(scope) ? 'pf-down' : undefined}>{syncLabel(scope)}
              {scope.failure && !(scope.failure === 'RECONNECT' && scope.status !== 'Reconnect required')
                && <small>{failureDetails[scope.failure]}</small>}
              {scope.retryAt && <small>Retry after {timestamp(scope.retryAt)}</small>}
              {retained(scope) && <small>Showing prior snapshot</small>}</td>
            <td>{timestamp(scope.lastSuccess)}</td>
            <td>{timestamp(scope.lastAttempt)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>;
  })}</div>;
}
