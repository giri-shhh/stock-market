import { Dropdown } from "@/components/common/Dropdown";
import { RangeSelector } from "@/components/market-pulse/DashboardHeader";
import { useStockHistory, useWatchlist } from "./useWatchlist";
import { watchlistDataService } from "./watchlistDataService";
import type { MarketRange } from "./marketTypes";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { MarketLink } from "@/components/chrome/MarketLink";
import { IndianStockMark, SymbolMark } from "@/components/common/SymbolMark";
import { ChangeIndicator } from "@/components/market-pulse/QuotePanel";
import { QuoteFreshness } from "@/components/market-pulse/QuoteFreshness";
import {
  usSearch,
  useUsPrices,
  iexNotice,
  type UsInstrument,
} from "./usMarket";
import { DetailChart } from "./DetailChart";
import { TechnicalsPanel } from "./IndexAnalysis";
import { DepthPanel, FuturesPanel, OptionsPanel } from "./IndexDerivatives";
import { parseBars, parseFutures, useUpstoxResource } from "./indexDataService";
import { IndexMessage, IndexPanel, IndexTime, price } from "./IndexPanels";
import { futureBasis, indexIntervals, type IndexInterval } from "./indexModel";
import {
  formatSigned,
  formatValue,
  istDate,
  sessionDateLabel,
} from "./marketFormat";
import {
  CorporateActions,
  Financials,
  Fundamentals,
  StockDepth,
  StockNews,
  StockStats,
} from "./StockPanels";
import { StockScreener } from "./StockScreener";
import {
  equityBars,
  parseStockListing,
  parseStocks,
  stockTabs,
  stockUrl,
  useStockFeed,
  useStockResource,
  type StockListing,
  type StockTab,
} from "./stockDataService";
import type { UpstoxQuote } from "./upstoxDataService";

function Breadcrumb({
  label,
  stocksUrl = "/stocks",
}: {
  label?: string;
  stocksUrl?: string;
}) {
  return (
    <nav className="mp-index-breadcrumb" aria-label="Breadcrumb">
      <MarketLink href="/">Market Pulse</MarketLink>
      <CaretRight size={12} aria-hidden="true" />
      {label ? (
        <>
          <MarketLink href={stocksUrl}>Stocks</MarketLink>
          <CaretRight size={12} aria-hidden="true" />
          <strong aria-current="page">{label}</strong>
        </>
      ) : (
        <strong aria-current="page">Stocks</strong>
      )}
    </nav>
  );
}

function ListingMark({
  stock,
  large = false,
}: {
  stock: StockListing;
  large?: boolean;
}) {
  return (
    <span
      className={`mp-stock-tile${large ? " mp-stock-tile--heading" : ""}`}
      aria-hidden="true"
    >
      <IndianStockMark
        symbol={stock.symbol}
        exchange={stock.exchange}
        isin={stock.isin}
      />
    </span>
  );
}

function StockDerivatives({
  stock,
  now,
  spot,
  preview,
  params,
}: {
  stock: StockListing;
  now: number;
  spot?: UpstoxQuote;
  preview: boolean;
  params: URLSearchParams;
}) {
  const navigate = useNavigate();
  const { id, symbol } = stock;
  const futures = useStockResource(id, "futures", parseFutures, 20_000);
  const expiry = params.get("expiry");
  const requested = params.get("contract");
  const nearest = futures.value?.[0];
  const basis = nearest ? futureBasis(nearest, spot, now) : null;
  return preview ? (
    <OptionsPanel {...{ id, now }} stock preview>
      {nearest ? (
        <dl className="mp-stock-readings">
          <div>
            <dt>Nearest future · {sessionDateLabel(nearest.expiry)}</dt>
            <dd>
              {price(nearest.ltp)}
              <ChangeIndicator percent={nearest.changePercent} arrows={false} />
            </dd>
          </div>
          <div>
            <dt>Basis</dt>
            <dd>{basis === null ? "—" : formatSigned(basis, 2)}</dd>
          </div>
        </dl>
      ) : (
        <IndexMessage>
          {futures.loading
            ? "Loading futures…"
            : "Futures unavailable from Upstox."}
        </IndexMessage>
      )}
    </OptionsPanel>
  ) : (
    <div className="mp-index-section">
      <OptionsPanel
        {...{ id, now }}
        stock
        requestedExpiry={expiry}
        onExpiry={(next, replace) =>
          navigate(
            stockUrl(id, "fno", {
              expiry: next,
              ...(replace && requested && !expiry
                ? { contract: requested }
                : {}),
            }),
            { replace },
          )
        }
      />
      <FuturesPanel
        {...{ id, now, spot }}
        stock
        title={`${symbol} futures`}
        futures={futures.value ?? []}
        loading={futures.loading}
      />
      <DepthPanel
        {...{ id, now, spot, expiry, requested }}
        stock
        futures={futures.value ?? []}
        onSelect={(contract) => navigate(stockUrl(id, "fno", { contract }))}
      />
    </div>
  );
}

function StockDetail({
  stock,
  listings,
}: {
  stock: StockListing;
  listings: StockListing[];
}) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);
  const { id, name, symbol, exchange } = stock;
  const tabs = (Object.keys(stockTabs) as StockTab[]).filter(
    (tab) => tab !== "fno" || stock.derivatives,
  );
  const requested = params.get("tab") as StockTab | null;
  const tab = requested && tabs.includes(requested) ? requested : "terminal";
  const rawInterval = params.get("interval");
  const interval =
    rawInterval && Object.hasOwn(indexIntervals, rawInterval)
      ? (rawInterval as IndexInterval)
      : "5m";
  const timeframe = interval === "5m" ? undefined : { interval };
  const terminal = tab === "terminal";
  const technicals = tab === "technicals";
  const showChart = terminal || technicals;
  const [warmup, setWarmup] = useState(false);
  const loadWarmup = useCallback(() => setWarmup(true), []);
  const feed = useStockFeed(stock, now, showChart, showChart, terminal, warmup);
  const daily = useStockResource(
    technicals || (showChart && interval === "1D") ? id : null,
    "daily",
    parseBars,
    300_000,
  );
  const today = istDate.format(now);
  const bars = useMemo(() => {
    if (interval !== "1D") return equityBars(feed.history, interval);
    const dailyBars = daily.value ?? [];
    if (feed.history.session !== today) return dailyBars;
    const todayBars = equityBars(feed.history, "1m");
    const dayOpen = Date.parse(today + "T09:15:00+05:30");
    const currentDay =
      todayBars.length &&
      todayBars.every(({ start }, index) => start === dayOpen + index * 60_000)
        ? equityBars(feed.history, "1D")[0]
        : undefined;
    return currentDay
      ? [...dailyBars, { ...currentDay, provisional: true }]
      : dailyBars;
  }, [daily.value, feed.history, interval, today]);
  const last = bars.at(-1);
  const session =
    interval === "1D"
      ? last
        ? istDate.format(last.start)
        : null
      : feed.history.session;
  const chartLoading = interval === "1D" ? daily.loading : feed.chartPending;
  const { quote, status } = feed;
  const phase =
    quote?.marketState === "PRE_OPEN"
      ? "Pre-open"
      : quote?.marketState === "OPEN"
        ? "Market open"
        : null;
  const onInterval = (selected: IndexInterval) =>
    navigate(
      stockUrl(id, tab, selected === "5m" ? {} : { interval: selected }),
    );

  return (
    <>
      <Breadcrumb label={symbol} />
      <header className="mp-stock-heading">
        <div className="mp-stock-identity">
          <ListingMark stock={stock} large />
          <div>
            <h1>{symbol}</h1>
            <p>{name}</p>
            <small>{exchange} · Equity</small>
          </div>
        </div>
        <div className="mp-stock-spot">
          <strong>
            {quote?.value == null ? "—" : `₹${price(quote.value)}`}
          </strong>
          <ChangeIndicator
            percent={quote?.sessionChangePercent ?? null}
            amount={quote?.sessionChange ?? undefined}
            arrows={false}
          />
        </div>
        <div className="mp-index-header-meta mp-stock-meta">
          <div>
            <QuoteFreshness
              label={symbol}
              source="Upstox"
              status={status}
              timestamp={quote?.timestamp}
              session={quote?.session}
            />{" "}
            {status} · Upstox {phase && `· ${phase}`}
          </div>
          <div>
            Quote as of <IndexTime timestamp={quote?.timestamp} />
          </div>
        </div>
        <Dropdown aria-label="Switch stock" value={id} onChange={(event) => {
          const next = listings.find((item) => item.id === event.target.value);
          if (next) {
            const nextTab = tab === "fno" && !next.derivatives ? "terminal" : tab;
            navigate(stockUrl(next.id, nextTab, nextTab === "terminal" || nextTab === "technicals" ? timeframe : {}));
          }
        }}>
          {listings.filter((item) => item.status === "SUPPORTED").map((item) =>
            <option key={item.id} value={item.id}>{item.symbol} ({item.exchange})</option>)}
        </Dropdown>
      </header>
      <nav className="mp-index-tabs" aria-label="Stock views">
        {tabs.map((item) => (
          <MarketLink
            key={item}
            href={stockUrl(
              id,
              item,
              item === "terminal" || item === "technicals" ? timeframe : {},
            )}
            aria-current={item === tab ? "page" : undefined}
          >
            {stockTabs[item]}
          </MarketLink>
        ))}
      </nav>
      {requested && requested !== tab && (
        <IndexMessage>
          This listing does not support the requested view.
        </IndexMessage>
      )}
      {(terminal || tab === "overview") && <StockStats {...{ id, quote }} />}
      {showChart && (
        <div className="mp-index-main mp-stock-main">
          <DetailChart
            {...{ now, interval, onInterval }}
            instrument={{
              id,
              label: symbol,
              kind: "equity",
              unit: "INR",
              precision: 2,
              stock: { feed, loadWarmup },
              row: {
                id: stock.quoteId,
                label: symbol,
                group: "indian",
                quote,
                status,
              },
              daily:
                interval === "1D"
                  ? { ...daily, value: bars }
                  : technicals
                    ? daily
                    : undefined,
            }}
          />
          <div className="mp-index-side">
            {terminal ? (
              <>
                <StockDepth
                  stock={stock}
                  book={feed.book}
                  status={feed.bookStatus}
                  loading={feed.bookLoading}
                />
                <Fundamentals id={id} />
              </>
            ) : (
              <TechnicalsPanel
                {...{ id, bars, session, interval, onInterval }}
                daily={daily.value ?? []}
                loading={chartLoading}
              />
            )}
          </div>
        </div>
      )}
      {terminal && (
        <div
          className={`mp-stock-previews${stock.derivatives ? " mp-stock-previews--fno" : ""}`}
        >
          <Financials id={id} preview />
          <CorporateActions id={id} preview />
          {stock.derivatives && (
            <StockDerivatives
              {...{ stock, now, params }}
              spot={quote}
              preview
            />
          )}
        </div>
      )}
      {tab === "overview" && <Fundamentals id={id} />}
      {tab === "financials" && <Financials id={id} />}
      {tab === "corporate-actions" && <CorporateActions id={id} />}
      {tab === "news" && <StockNews id={id} />}
      {tab === "fno" && (
        <StockDerivatives
          {...{ stock, now, params }}
          spot={quote}
          preview={false}
        />
      )}
    </>
  );
}

export function UsStock() {
  const { usStockId } = useParams();
  const { hash } = useLocation();
  const [interval, onInterval] = useState<IndexInterval>("5m");
  const label =
    usStockId && /^[a-z][a-z0-9-]{0,14}$/i.test(usStockId)
      ? usStockId.toUpperCase().replace("-", ".")
      : undefined;
  const [range, setRange] = useState<MarketRange>("1D");
  const { rows, mode } = useWatchlist(watchlistDataService, 0, false);
  const row = rows.find(
    (item) => item.group === "us-stocks" && item.label === label,
  );
  const fallback = row && !row.alpaca && row.quote ? row : undefined;
  const points = useStockHistory(
    watchlistDataService.history,
    fallback?.id,
    range,
  );
  const [info, setInfo] = useState<UsInstrument>();
  const { prices, disconnected } = useUsPrices(label ? [label] : [], 1);
  const quote = label ? prices[label] : undefined;
  const liveQuote = info?.symbol === label ? info : row?.quote;
  const showChart = !!label && (mode !== "loading" || !!info || !!quote?.price);
  useEffect(() => {
    if (showChart && hash === "#us-chart")
      document.getElementById("us-chart")?.scrollIntoView?.();
  }, [showChart, hash]);
  useEffect(() => {
    if (!label) return;
    const controller = new AbortController();
    void usSearch(label, controller.signal)
      .then((rows) => setInfo(rows.find((row) => row.symbol === label)))
      .catch(() => {});
    return () => controller.abort();
  }, [label]);
  useEffect(() => {
    const previous = document.title;
    document.title = `${label ?? "Stocks"} | Market Pulse`;
    return () => {
      document.title = previous;
    };
  }, [label]);

  return (
    <main className="mp-app mp-index mp-market-detail mp-stock">
      <Breadcrumb
        stocksUrl="/stocks?market=us"
        label={label ?? "Stock detail"}
      />
      {label && showChart ? (
        <>
          <header className="mp-stock-heading">
            <div className="mp-stock-identity">
              <span
                className="mp-stock-tile mp-stock-tile--heading"
                aria-hidden="true"
              >
                <SymbolMark symbol={label} size={58} showTitle={false} />
              </span>
              <div>
                <h1>{label}</h1>
                {liveQuote?.name && liveQuote.name !== label && (
                  <p>{liveQuote.name}</p>
                )}
                <small>{liveQuote?.exchange || "U.S. equity"}</small>
              </div>
            </div>
            <div className="mp-stock-spot">
              <strong>
                {quote?.price != null
                  ? `$${formatValue(quote.price, 2)}`
                  : fallback?.quote
                    ? "$" + formatValue(fallback.quote.value, 2)
                    : "—"}
              </strong>
              <ChangeIndicator
                percent={
                  quote?.percent ??
                  fallback?.quote?.sessionChangePercent ??
                  null
                }
                arrows={false}
              />
            </div>
            {quote && (
              <small title={quote.feed === "iex" ? iexNotice : undefined}>
                {disconnected ? "DISCONNECTED" : quote.source} ·{" "}
                {quote.feed.toUpperCase()}
                {quote.source !== "MARKET CLOSED" &&
                  " · " + quote.session.replaceAll("_", " ")}
                {quote.lastTrade &&
                  " · " + new Date(quote.lastTrade).toLocaleString()}
              </small>
            )}
          </header>
          {quote?.daily && (
            <p className="mp-us-day-range">
              Day range ${formatValue(quote.daily.low, 2)}–$
              {formatValue(quote.daily.high, 2)} USD
            </p>
          )}
          <div id="us-chart">
            <IndexPanel
              title="Price history"
              controls={
                fallback && (
                  <RangeSelector range={range} onRangeChange={setRange} />
                )
              }
            >
              <DetailChart
                now={Date.now()}
                interval={interval}
                onInterval={onInterval}
                instrument={{
                  id: "us-" + usStockId,
                  label,
                  kind: "us-stock",
                  points: fallback ? points : undefined,
                  loading: !!fallback && !points,
                  unit: "USD",
                  precision: 2,
                }}
              />
            </IndexPanel>
          </div>
        </>
      ) : (
        <h1>{mode === "loading" ? "Loading stock…" : "Stock unavailable"}</h1>
      )}
    </main>
  );
}

export function Stocks() {
  const { stockId } = useParams();
  const { value, loading, failed } = useUpstoxResource(
    stockId ? "/stocks" : null,
    parseStocks,
    300_000,
  );
  const configured = value?.find(({ id }) => id === stockId);
  const needsListing =
    !loading &&
    !!stockId &&
    /^[a-z0-9-]+$/.test(stockId) &&
    configured?.status !== "SUPPORTED";
  const listing = useStockResource(
    needsListing ? stockId : null,
    "listing",
    parseStockListing,
  );
  const stock = listing.value?.id === stockId ? listing.value : configured;
  const pending = loading || listing.loading;
  const choices =
    stock && stock !== configured
      ? [...(value ?? []).filter((row) => row.id !== stock.id), stock]
      : (value ?? []);
  useEffect(() => {
    const previous = document.title;
    document.title = `${stock?.symbol ?? "Stocks"} | Market Pulse`;
    return () => {
      document.title = previous;
    };
  }, [stock?.symbol]);

  if (!stockId)
    return (
      <main className="mp-app mp-stocks">
        <StockScreener />
      </main>
    );

  return (
    <main className="mp-app mp-index mp-market-detail mp-stock">
      {stock?.status === "SUPPORTED" ? (
        <StockDetail key={stock.id} stock={stock} listings={choices} />
      ) : (
        <>
          <Breadcrumb label={stock?.symbol ?? "Stock detail"} />
          <h1>{pending ? "Loading stock…" : "Stock unavailable"}</h1>
          {!pending && (
            <IndexPanel title="Find a stock">
              <IndexMessage>
                {stock?.status === "UNSUPPORTED"
                  ? "This listing is unsupported by the Upstox equity catalog."
                  : stock?.status === "UNAVAILABLE" || failed
                    ? "The stock catalog is temporarily unavailable."
                    : "This listing ID is outside the configured stock directory."}
              </IndexMessage>
              <div className="mp-index-toolbar">
                <MarketLink href="/stocks">Browse stocks</MarketLink>
              </div>
            </IndexPanel>
          )}
        </>
      )}
    </main>
  );
}
