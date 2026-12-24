import { BookmarkSimple, SpinnerGap } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dropdown } from "@/components/common/Dropdown";
import { useRemembered } from "@/lib/remembered";
import {
  bookmarkKey,
  getNewsFilters,
  newsCategories,
  selectNews,
  storyCategory,
} from "./newsModel";
import { marketNewsDataService } from "./marketNewsDataService";
import type { MarketNews } from "./marketTypes";
import { useMarketNews } from "./useMarketNews";
import "@/styles/market-news.css";

function StoryImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      className="mp-feed-image"
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
    />
  );
}

function relativeTime(value: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(value)) / 60000),
  );
  return minutes < 60
    ? `${minutes} min ago`
    : `${Math.floor(minutes / 60)}h ago`;
}

function StoryCard({
  article,
  saved,
  onBookmark,
}: {
  article: MarketNews;
  saved: boolean;
  onBookmark: () => void;
}) {
  const category = storyCategory(article);
  return (
    <article className="mp-feed-card">
      {article.imageUrl && (
        <StoryImage key={article.imageUrl} src={article.imageUrl} />
      )}
      <div className="mp-feed-copy">
        <div className="mp-feed-meta">
          <div>
            <strong data-category={category}>{category}</strong>
            <span>{article.source ?? "Market Pulse"}</span>
            <time dateTime={article.timestamp}>
              {relativeTime(article.timestamp)}
            </time>
          </div>
          <button
            className="mp-feed-save"
            type="button"
            aria-label={`${saved ? "Remove bookmark" : "Bookmark"} ${article.headline}`}
            aria-pressed={saved}
            onClick={onBookmark}
          >
            <BookmarkSimple size={19} weight={saved ? "fill" : "regular"} />
          </button>
        </div>
        <h2>
          {article.url ? (
            <a href={article.url} target="_blank" rel="noreferrer">
              {article.headline}
            </a>
          ) : (
            article.headline
          )}
        </h2>
        {article.summary && <p>{article.summary}</p>}
        {!!article.tickers?.length && (
          <ul className="mp-feed-tickers" aria-label="Related stocks">
            {article.tickers.map((ticker) => (
              <li key={ticker}>{ticker}</li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

// Place each story in the shortest column without changing reading or keyboard order.
function useStoryMasonry(stories: MarketNews[]) {
  const grid = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const container = grid.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const cards = Array.from(container.querySelectorAll("article"));
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(container);
      const gap = parseFloat(style.columnGap);
      const columns = Number(style.getPropertyValue("--feed-columns"));
      const bottom = Array<number>(columns).fill(0);
      const heights = cards.map((card) => card.getBoundingClientRect().height);
      cards.forEach((card, index) => {
        const column = bottom.indexOf(Math.min(...bottom));
        card.style.gridArea = `1 / ${column + 1}`;
        card.style.marginTop = `${bottom[column]}px`;
        bottom[column] += heights[index] + gap;
      });
    });
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [stories]);
  return grid;
}

export function NewsPage() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => getNewsFilters(params), [params]);
  const [bookmarks, setBookmarks] = useRemembered(
    "marketNewsBookmarks:v1",
    (v) =>
      Array.isArray(v)
        ? v.filter((x): x is string => typeof x === "string")
        : undefined,
    [],
  );
  const [visible, setVisible] = useState(12);
  const activeCategory = useRef<HTMLButtonElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const news = useMarketNews(marketNewsDataService, 0, 100);
  const { articles, featured } = news;
  const selected = useMemo(
    () => selectNews({ articles, featured }, filters, []),
    [articles, featured, filters],
  );
  const stories = useMemo(() => selected.slice(0, visible), [selected, visible]);
  const grid = useStoryMasonry(stories);

  useEffect(() => {
    activeCategory.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [filters.category]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        entry.isIntersecting &&
        setVisible((v) => Math.min(v + 12, selected.length)),
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [selected.length, visible]);
  function update(name: string, value?: string) {
    const next = new URLSearchParams(params);
    value ? next.set(name, value) : next.delete(name);
    setParams(next, { replace: name === "q", preventScrollReset: true });
  }
  function toggleBookmark(article: MarketNews) {
    const key = bookmarkKey(article);
    setBookmarks((items) =>
      items.includes(key)
        ? items.filter((item) => item !== key)
        : [...items, key],
    );
  }
  return (
    <main className="mp-news mp-news-feed-page" aria-label="Market Pulse News">
      {/* <header className="mp-news-header">
        <h1 id="mp-news-title">
          Market Pulse <span>·</span> News <i aria-label="Live" />
        </h1>
        <div className="mp-news-header-controls">
          <label className="mp-news-search">
            <MagnifyingGlass size={19} />
            <input
              aria-label="Search news"
              type="search"
              placeholder="Search news"
              value={filters.search}
              onChange={(e) => update("q", e.target.value || undefined)}
            />
          </label>
          <button className="mp-news-saved" type="button">
            ⌑ <span>Saved</span>
          </button>
        </div>
      </header> */}
      {/* <NewsQuotes /> */}
      <nav
        className="mp-news-filters mp-feed-toolbar"
        aria-label="News filters"
      >
        <div className="mp-news-categories">
          {Object.entries(newsCategories).map(([key, label]) => (
            <button
              type="button"
              key={key}
              ref={filters.category === key ? activeCategory : null}
              aria-pressed={filters.category === key}
              onClick={() =>
                update("category", key === "top" ? undefined : key)
              }
            >
              {label}
            </button>
          ))}
        </div>
        <div className="mp-news-sort-filters">
          <label className="mp-news-toggle">
            High impact
            <input
              className="mp-news-switch"
              type="checkbox"
              checked={filters.highImpact}
              onChange={() =>
                update("impact", filters.highImpact ? undefined : "high")
              }
            />
          </label>
          <label className="mp-feed-sort">
            Sort by
            <Dropdown
              aria-label="Sort stories"
              value={filters.sort}
              onChange={(e) =>
                update("sort", e.target.value === "impact" ? undefined : e.target.value)
              }
            >
              <option value="impact">Impact</option>
              <option value="latest">Latest</option>
              <option value="oldest">Oldest</option>
            </Dropdown>
          </label>
        </div>
      </nav>
      {news.status === "loading" && (
        <p className="mp-news-state">Loading market news…</p>
      )}
      {news.status === "unavailable" && (
        <p className="mp-news-state">
          Market news is temporarily unavailable.{" "}
          <button
            className="mp-news-text-button"
            onClick={() => location.reload()}
          >
            Retry news
          </button>
        </p>
      )}
      {!!selected.length && (
        <section ref={grid} className="mp-feed-grid" aria-label="News stories">
          {stories.map((article) => (
            <StoryCard
              key={article.id}
              article={article}
              saved={bookmarks.includes(bookmarkKey(article))}
              onBookmark={() => toggleBookmark(article)}
            />
          ))}
        </section>
      )}
      {news.status === "ready" && !selected.length && (
        <p className="mp-news-state">No stories match these filters.</p>
      )}
      {visible < selected.length && (
        <div ref={sentinel} className="mp-feed-loading">
          <SpinnerGap size={22} /> Loading more stories…
        </div>
      )}
    </main>
  );
}
