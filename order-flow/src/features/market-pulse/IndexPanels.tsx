import { useId, type ReactNode } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { MarketLink } from '@/components/chrome/MarketLink';
import { formatClockWithSeconds, formatValue, istDate, sessionDateLabel } from './marketFormat';

export function IndexBreadcrumb({ label }: { label?: string }) {
  return <nav className="mp-index-breadcrumb" aria-label="Breadcrumb">
    <MarketLink href="/">Market Pulse</MarketLink><CaretRight size={12} aria-hidden="true" />
    {label ? <><MarketLink href="/indices">Indices</MarketLink><CaretRight size={12} aria-hidden="true" />
      <strong aria-current="page">{label}</strong></> : <strong aria-current="page">Indices</strong>}
  </nav>;
}

export function IndexPanel({ title, titleAccessory, href, linkLabel = 'View details', controls, busy, className, children }: {
  title: string; titleAccessory?: ReactNode; href?: string; linkLabel?: ReactNode; controls?: ReactNode;
  busy?: boolean; className?: string; children: ReactNode;
}) {
  const titleId = useId();
  return <section className={className ? `mp-index-panel ${className}` : 'mp-index-panel'} aria-labelledby={titleId} aria-busy={busy || undefined}>
    <div className="mp-index-panel-head">
      <div className="mp-index-panel-title"><h2 id={titleId}>{title}</h2>{titleAccessory}</div>
      <div className="mp-index-controls">{controls}{href && <MarketLink href={href}>{linkLabel}</MarketLink>}</div>
    </div>
    {children}
  </section>;
}

export function IndexMessage({ children }: { children: ReactNode }) {
  return <p className="mp-index-message" role="status">{children}</p>;
}

export function IndexTime({ timestamp }: { timestamp?: number | null }) {
  if (!timestamp) return <>Unavailable</>;
  const iso = new Date(timestamp).toISOString();
  return <time dateTime={iso}>{sessionDateLabel(istDate.format(timestamp))}, {formatClockWithSeconds(iso)}</time>;
}

export const price = (value?: number | null, decimals = 2) => value == null ? '—' : formatValue(value, decimals);
export const quantity = (value?: number | null) => price(value, 0);
