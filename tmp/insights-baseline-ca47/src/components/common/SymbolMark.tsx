import { useEffect, useState } from 'react';
import { loadUnderlyingLogos, stockLogoSources } from '@/lib/underlyingLogos';
import './symbol-mark.css';

/*
 * The instrument's mark.
 *
 * Every insight card used to open with the same bar-chart glyph, which says
 * "a chart" on a screen that is already a chart and never says WHICH
 * instrument is being read. This draws the instrument instead: a monogram
 * built from the symbol, curated for the nine index series and derived for
 * the 208 stock underlyings.
 *
 * Real artwork comes from `public/brand/underlyings/` when we hold a mark for
 * the symbol (see `lib/underlyingLogos`), and the monogram stays behind it as
 * the fallback for a missing entry or a file that fails to load. `src`
 * overrides both.
 *
 * The marks are trademarks of their issuers, shown to identify the instrument
 * being quoted. They are never drawn as an endorsement.
 */

/** The index series, where initials alone would be ambiguous. */
const INDEX_MONOGRAM: Record<string, string> = {
  NIFTY: 'NF',
  BANKNIFTY: 'BN',
  FINNIFTY: 'FN',
  MIDCPNIFTY: 'MC',
  NIFTYNXT50: 'N5',
  SENSEX: 'SX',
  SENSEX50: 'S5',
  BANKEX: 'BX',
  FOCIT: 'IT',
};

/**
 * Two characters, upper case. Curated for an index, and the symbol's own
 * first two letters or digits for a stock — predictable, so the same symbol
 * always draws the same mark.
 */
export function symbolMonogram(symbol: string): string {
  const key = (symbol || '').trim().toUpperCase();
  if (INDEX_MONOGRAM[key]) return INDEX_MONOGRAM[key];
  const letters = key.replace(/[^A-Z0-9]/g, '');
  return letters.slice(0, 2) || '—';
}

interface SymbolMarkProps {
  symbol: string;
  kind?: 'index' | 'stock';
  /** Edge of the square, in pixels. */
  size?: number;
  /** Overrides the held artwork. The monogram stays as the fallback. */
  src?: string;
  isin?: string | null;
  useLocal?: boolean;
  /** Fit inside an existing badge, including when the artwork is a wordmark. */
  contained?: boolean;
  fallback?: string;
  /**
   * The native hover title naming the symbol. Off on a reading surface (an
   * insight box), where the name is already printed beside the mark and the
   * owner's rule forbids native tooltips.
   */
  showTitle?: boolean;
  className?: string;
}

interface IndianStockMarkProps {
  symbol: string;
  exchange?: 'NSE' | 'BSE';
  isin?: string | null;
}

export function IndianStockMark({ symbol, exchange, isin }: IndianStockMarkProps) {
  const id = isin?.trim().toUpperCase();
  return <SymbolMark symbol={symbol} useLocal={exchange !== 'BSE'}
    isin={id && /^IN[A-Z0-9]{9}[0-9]$/.test(id) ? id : null}
    fallback={symbol.slice(0, 1)} contained showTitle={false} className="is-indian-equity" />;
}

export function SymbolMark(props: SymbolMarkProps) {
  const { symbol, isin, src, useLocal } = props;
  return <SymbolArtwork key={JSON.stringify([symbol, isin, src, useLocal])} {...props} />;
}

function SymbolArtwork({ symbol, kind = 'stock', size = 22, src, isin, useLocal = true, contained = false,
  fallback, showTitle = true, className = '' }: SymbolMarkProps) {
  const monogram = fallback || symbolMonogram(symbol);
  const [sources, setSources] = useState(() => src ? [src] : stockLogoSources(symbol, isin, useLocal));
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // A wordmark is three times wider than it is tall. Contained in a square it
  // becomes an 8px sliver, so the tile widens to fit it instead.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (src || !useLocal) return;
    let cancelled = false;
    void loadUnderlyingLogos().then(() => {
      if (!cancelled) setSources(stockLogoSources(symbol, isin));
    });
    return () => { cancelled = true; };
  }, [symbol, isin, src, useLocal]);
  const art = sources[index];
  return (
    <span
      className={`ui-symbol-mark is-${kind}${art && loaded ? ' has-art' : ''}${contained ? ' is-contained' : wide ? ' is-wide' : ''}${className ? ` ${className}` : ''}`}
      style={{ ['--mark-size' as string]: `${size}px` }}
      role="img"
      aria-label={symbol}
      title={showTitle ? symbol : undefined}
    >
      <span className="ui-symbol-mark__text" aria-hidden="true">{monogram}</span>
      {art && <img
        className="ui-symbol-mark__art"
        key={art}
        src={art}
        alt=""
        aria-hidden="true"
        loading="lazy"
        onError={() => {
          setLoaded(false);
          setWide(false);
          setIndex(index + 1);
        }}
        onLoad={event => {
          const image = event.currentTarget;
          if (image.naturalWidth && image.naturalHeight) setWide(image.naturalWidth / image.naturalHeight > 1.6);
          setLoaded(true);
        }}
      />}
    </span>
  );
}
