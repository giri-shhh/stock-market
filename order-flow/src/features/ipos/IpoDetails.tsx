import { ArrowUpRight } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { istDate, sessionDateLabel } from '@/features/market-pulse/marketFormat';
import { amount } from '@/features/portfolio/portfolioApi';
import type { Detail, Ipo } from './ipoApi';
import { Prospectuses } from './Prospectuses';

export const unavailable = 'Unavailable';
export const lifecycleLabels = { open: 'Open', upcoming: 'Upcoming', closed: 'Closed', listed: 'Listed' };
const issueLabels = { regular: 'Mainboard', sme: 'SME' };
const indianNumber = new Intl.NumberFormat('en-IN');
const range = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
});

export function companyName(ipo: Ipo) {
  return ipo.name ?? ipo.symbol ?? ipo.id;
}

export function issueLabel(issueType: Ipo['issueType']) {
  return issueType && issueLabels[issueType] || unavailable;
}

export function Status({ status }: { status: Ipo['status'] }) {
  return <span className="mp-ipo-badge" data-tone={status}>{status && lifecycleLabels[status] || unavailable}</span>;
}

export function priceBand(ipo: Ipo) {
  if (ipo.minimumPrice == null || ipo.maximumPrice == null) return unavailable;
  const minimum = amount(ipo.minimumPrice, 'INR');
  return ipo.minimumPrice === ipo.maximumPrice ? minimum : minimum + ' – ' + amount(ipo.maximumPrice, 'INR');
}

export function subscription(value: Ipo['totalSubscription']) {
  return value == null ? unavailable : amount(value) + '×';
}

export function shares(value: number | null) {
  return value == null ? unavailable : indianNumber.format(value);
}

export function IpoDate({ date }: { date: string | null }) {
  return date ? <time dateTime={date}>{sessionDateLabel(date)}</time> : <>{unavailable}</>;
}

export function BiddingDates({ start, end }: { start: string | null; end: string | null }) {
  if (!start || !end) {
    if (start || end) return <>{start ? 'Opens ' : 'Closes '}<IpoDate date={start ?? end} /></>;
    return <>{unavailable}</>;
  }
  if (start >= end) return <IpoDate date={start} />;
  return <>{range.formatRange(new Date(start + 'T00:00:00+05:30'), new Date(end + 'T00:00:00+05:30'))}</>;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="mp-ipo-link" href={href} target="_blank" rel="noopener noreferrer">
    {children} <ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

export function IpoDetails({ detail, listSubscription }: { detail: Detail; listSubscription: Ipo['totalSubscription'] }) {
  const { ipo, registrar } = detail;
  const today = istDate.format(Date.now());
  const timeline = [
    { label: 'Bid opens', date: ipo.biddingStart, reached: ipo.status != null && ipo.status !== 'upcoming' },
    { label: 'Bid closes', date: ipo.biddingEnd, reached: ipo.status === 'closed' || ipo.status === 'listed' },
    { label: 'Allotment', date: detail.allotmentDate, reached: ipo.status === 'listed' },
    { label: 'Listing', date: detail.listingDate, reached: ipo.status === 'listed' },
  ];
  const allotmentLink = registrar?.allotmentUrl;
  return <>
    <header className="mp-ipo-detail-heading">
      <div>
        <h2>{companyName(ipo)}</h2>
        <div className="mp-ipo-tags">
          <span className="mp-ipo-badge">{issueLabel(ipo.issueType)}</span>
          {detail.exchanges.length > 0 && <span className="mp-ipo-badge">{detail.exchanges.join(' · ')}</span>}
          <Status status={ipo.status} />
        </div>
      </div>
      {allotmentLink && <ExternalLink href={allotmentLink}>Check allotment</ExternalLink>}
    </header>
    <dl className="mp-ipo-metrics">
      <div><dt>Price band</dt><dd>{priceBand(ipo)}</dd></div>
      <div><dt>Lot size</dt><dd>{shares(detail.lotSize)}{detail.lotSize !== null && ' shares'}</dd></div>
      <div><dt>Minimum bid</dt><dd>{detail.minimumBid === null ? unavailable : amount(detail.minimumBid, 'INR')}</dd>
        {detail.minimumQuantity !== null && <small>{shares(detail.minimumQuantity)} shares minimum</small>}</div>
      <div><dt>Issue size</dt><dd>{detail.issueSizeCrores === null ? unavailable : amount(detail.issueSizeCrores, 'INR') + ' Cr'}</dd></div>
    </dl>
    <ol className="mp-ipo-timeline" aria-label="IPO timeline in IST">
      {timeline.map(({ label, date, reached }) => <li key={label}
        data-reached={!!date && (date < today || (date === today && reached))}>
        <span>{label}</span><strong><IpoDate date={date} /></strong>
      </li>)}
    </ol>
    {(detail.dailyStartTime || detail.dailyEndTime) && <div className="mp-ipo-hours">
      Daily bidding {detail.dailyStartTime?.slice(0, 5) ?? unavailable} – {detail.dailyEndTime?.slice(0, 5) ?? unavailable} IST
    </div>}
    <div className="mp-ipo-market-metrics">
      <section>
        <h3>Total subscription <strong>{subscription(ipo.totalSubscription ?? listSubscription)}</strong></h3>
        <dl>
          <div><dt>QIB</dt><dd>{unavailable}</dd></div>
          <div><dt>NII</dt><dd>{unavailable}</dd></div>
          <div><dt>Retail</dt><dd>{unavailable}</dd></div>
        </dl>
      </section>
      <section>
        <h3>Unofficial GMP</h3>
        <p>{unavailable}</p>
      </section>
    </div>
    <dl className="mp-ipo-reference">
      <div><dt>Prospectus</dt><dd className="mp-ipo-links">
        {detail.rhpUrl && <ExternalLink href={detail.rhpUrl}>RHP</ExternalLink>}
        {detail.drhpUrl && <ExternalLink href={detail.drhpUrl}>DRHP</ExternalLink>}
        {!detail.rhpUrl && !detail.drhpUrl && unavailable}
      </dd></div>
      <div><dt>Registrar</dt><dd>
        {registrar?.website ? <ExternalLink href={registrar.website}>{registrar.name ?? 'Registrar website'}</ExternalLink>
          : registrar?.name ?? unavailable}
        {registrar?.contactName && <small>{registrar.contactName}</small>}
        {registrar?.email && <small>{registrar.email}</small>}
        {registrar?.phone && <small>{registrar.phone}</small>}
      </dd></div>
      <div><dt>Actual listing price</dt><dd>{detail.listingPrice === null ? unavailable : amount(detail.listingPrice, 'INR')}</dd></div>
    </dl>
    <Prospectuses key={ipo.id} detail={detail} company={companyName(ipo)} />
  </>;
}
