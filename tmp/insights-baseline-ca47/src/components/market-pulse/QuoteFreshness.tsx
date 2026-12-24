import { ArrowsClockwise, Camera, Circle, Clock, Info, Moon, Warning, XCircle } from '@phosphor-icons/react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefCallback } from 'react';
import { createPortal } from 'react-dom';
import { formatClockWithSeconds, istDate, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { quoteTimestamp, type QuoteStatus } from '@/features/market-pulse/quoteFreshness';

type DisplayStatus = QuoteStatus | 'Mixed statuses';

const statuses = {
  Live: { tone: 'live', Icon: Circle, description: 'Fresh streaming quote' },
  Snapshot: { tone: 'snapshot', Icon: Camera, description: 'Fresh polled quote' },
  Delayed: { tone: 'warning', Icon: Clock, description: 'Provider-reported feed delay' },
  'Market closed': { tone: 'neutral', Icon: Moon, description: 'Last quote for a known closed session' },
  Stale: { tone: 'warning', Icon: Warning, description: 'Last available price, freshness unconfirmed' },
  Reconnecting: { tone: 'warning', Icon: ArrowsClockwise, description: 'Live connection recovering' },
  Unavailable: { tone: 'neutral', Icon: XCircle, description: 'No usable market quote' },
} satisfies Record<QuoteStatus, { tone: string; Icon: typeof Circle; description: string }>;

function StatusIcon({ status }: { status: DisplayStatus }) {
  const { Icon, tone } = status === 'Mixed statuses' ? { Icon: Info, tone: 'warning' } : statuses[status];
  return <Icon className="mp-status-icon" data-tone={tone} weight={status === 'Live' ? 'fill' : 'bold'} aria-hidden="true" />;
}

type QuoteAnchorProps = Pick<HTMLAttributes<HTMLElement>,
  'aria-describedby' | 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'> & { ref: RefCallback<HTMLElement> };

function QuotePopover({ renderAnchor, children, legend = false, positionKey }: {
  renderAnchor: (props: QuoteAnchorProps, open: boolean, id: string, toggle: () => void) => ReactNode;
  children: ReactNode;
  legend?: boolean;
  positionKey?: string;
}) {
  const id = useId();
  const anchor = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mode, setMode] = useState<'hover' | 'focus' | 'pressed' | null>(null);
  const open = mode !== null;

  useLayoutEffect(() => {
    if (!open || !anchor.current || !panel.current) return;
    const button = anchor.current;
    const popup = panel.current;
    const position = () => {
      const bounds = button.getBoundingClientRect();
      const { offsetWidth, offsetHeight } = popup;
      const { clientWidth, clientHeight } = document.documentElement;
      const left = Math.max(8, Math.min(bounds.left, clientWidth - offsetWidth - 8));
      const top = bounds.bottom + offsetHeight + 8 <= clientHeight ? bounds.bottom : bounds.top - offsetHeight;
      popup.style.left = `${left}px`;
      popup.style.top = `${Math.max(8, top)}px`;
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    resize?.observe(popup);
    resize?.observe(button);
    const visibility = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setMode(null);
    });
    visibility?.observe(button);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      resize?.disconnect();
      visibility?.disconnect();
    };
  }, [open, positionKey]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) && !panel.current?.contains(event.target)) {
        setMode(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setMode(null);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
      clearTimeout(leave.current);
    };
  }, [open]);

  const cancelLeave = () => clearTimeout(leave.current);
  const hideHover = () => {
    cancelLeave();
    leave.current = setTimeout(() => setMode((current) => current === 'hover' ? null : current), 120);
  };

  return <>
    {renderAnchor({
      ref: (element) => { anchor.current = element; },
      'aria-describedby': open ? id : undefined,
      onPointerEnter: (event) => {
        cancelLeave();
        if (event.pointerType === 'mouse' || event.pointerType === 'pen') setMode((current) => current ?? 'hover');
      },
      onPointerLeave: hideHover,
      onFocus: () => setMode('focus'),
      onBlur: () => setMode(null),
    }, open, id, () => setMode((current) => current === 'pressed' ? null : 'pressed'))}
    {open && createPortal(
      <div id={id} ref={panel} className="mp-status-popover" role={legend ? 'region' : 'tooltip'}
        aria-label={legend ? 'Quote status legend' : undefined} onPointerEnter={cancelLeave} onPointerLeave={hideHover}>
        {children}
      </div>, document.body)}
  </>;
}

export function QuoteTooltip({ renderAnchor, children, positionKey }: {
  renderAnchor: (props: QuoteAnchorProps, toggle: () => void) => ReactNode;
  children: ReactNode;
  positionKey?: string;
}) {
  return <QuotePopover positionKey={positionKey} renderAnchor={(props, _open, _id, toggle) => renderAnchor(props, toggle)}>
    {children}
  </QuotePopover>;
}

function StatusPopover({ label, trigger, children, status, card = false }: {
  label: string; trigger: ReactNode; children: ReactNode; status?: DisplayStatus; card?: boolean;
}) {
  return <QuotePopover legend={!status} renderAnchor={(props, open, id, toggle) =>
    <button {...props} type="button" className={card ? 'mp-card-status' : status ? 'mp-quote-status' : 'mp-status-legend'}
      data-status={status} aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={toggle}>{trigger}</button>
  }>{children}</QuotePopover>;
}

export function QuoteAsOf({ timestamp, unavailable = 'As-of time unavailable' }: {
  timestamp?: string | number | null; unavailable?: string;
}) {
  const time = quoteTimestamp(timestamp);
  if (time === null) return <span>{unavailable}</span>;
  const iso = new Date(time).toISOString();
  const today = istDate.format(time) === istDate.format(Date.now());
  return <span>As of <time dateTime={iso}>
    {!today && `${sessionDateLabel(istDate.format(time))} · `}{formatClockWithSeconds(iso)}
  </time></span>;
}

export type QuoteFreshnessDetails = {
  label: string; source: string; status: DisplayStatus; timestamp?: string | number | null; session?: string | null;
  observationDate?: string;
  details?: string;
  asOfUnavailable?: string;
};

function QuoteStatusDetails({ source, status, timestamp, session, observationDate, details,
  asOfUnavailable }: QuoteFreshnessDetails) {
  return <>
    <strong className="mp-status-label"><StatusIcon status={status} />{status}</strong>
    <span>{source}</span>
    {observationDate ? <span>Observation <time dateTime={observationDate}>{sessionDateLabel(observationDate)}</time></span>
      : <QuoteAsOf timestamp={timestamp} unavailable={asOfUnavailable} />}
    {session && <span>Session <time dateTime={session}>{sessionDateLabel(session)}</time></span>}
    {details && <span>{details}</span>}
  </>;
}

export function QuoteFreshness(quote: QuoteFreshnessDetails) {
  return <StatusPopover label={`${quote.label} quote status: ${quote.status}`} status={quote.status}
    trigger={<StatusIcon status={quote.status} />}>
    <QuoteStatusDetails {...quote} />
  </StatusPopover>;
}

export function QuotePanelStatus({ title, icon, quotes }: {
  title: string; icon: ReactNode; quotes: { id: string; freshness: QuoteFreshnessDetails }[];
}) {
  const statuses = new Set(quotes.map(({ freshness }) => freshness.status));
  const status = statuses.size > 1 ? 'Mixed statuses' : quotes[0]?.freshness.status ?? 'Unavailable';
  return <StatusPopover label={`${title} quote status: ${status}`} status={status} card trigger={icon}>
    {quotes.length ? <ul className="mp-card-status-list">
      {quotes.map(({ id, freshness }) => <li key={id}>
        <span className="mp-card-status-name">{freshness.label}</span>
        <QuoteStatusDetails {...freshness} />
      </li>)}
    </ul> : <strong className="mp-status-label"><StatusIcon status={status} />{status}</strong>}
  </StatusPopover>;
}

export function QuoteStatusLegend() {
  return <StatusPopover label="Quote status" trigger={<><Info aria-hidden="true" weight="bold" /> Quote status</>}>
    <ul className="mp-status-key">
      {(Object.keys(statuses) as QuoteStatus[]).map((status) => <li key={status}>
        <StatusIcon status={status} /><div><strong>{status}</strong><span>{statuses[status].description}</span></div>
      </li>)}
    </ul>
  </StatusPopover>;
}
