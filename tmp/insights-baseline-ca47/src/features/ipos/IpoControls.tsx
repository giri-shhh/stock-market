import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { PortfolioError } from '@/features/portfolio/portfolioApi';
import { IpoRequestError, type Page } from './ipoApi';

export function Pager({ result, onChange }: {
  result: Page<unknown>; onChange: (page: number) => void;
}) {
  if (result.totalPages < 2 && result.page <= 1) return null;
  return <nav className="mp-ipo-pager" aria-label="Pagination">
    <button type="button" className="mp-ipo-control" aria-label="Previous page" disabled={result.page <= 1}
      onClick={() => onChange(result.page - 1)}><CaretLeft aria-hidden="true" size={15} /></button>
    <span>Page {result.page}{result.totalPages >= result.page && ' of ' + result.totalPages}</span>
    <button type="button" className="mp-ipo-control" aria-label="Next page" disabled={result.page >= result.totalPages}
      onClick={() => onChange(result.page + 1)}><CaretRight aria-hidden="true" size={15} /></button>
  </nav>;
}

export function errorStatus(error: unknown) {
  return error instanceof IpoRequestError || error instanceof PortfolioError ? error.status : null;
}

export function IpoError({ error, retry }: { error: unknown; retry: () => void }) {
  const status = errorStatus(error);
  const message = status === 412 ? 'Reconnect Upstox with a current OAuth access token in Trading, then retry.'
    : status === 429 ? 'Upstox is receiving too many requests. Try again in a moment.'
    : status === 403 ? 'This Upstox connection does not have access to the requested IPO data.'
    : status === 404 ? 'The requested IPO data is no longer available.'
    : 'Unable to load IPO data. Try again.';
  return <div className="mp-ipo-error" role="alert">
    <span>{message} {status === 412 && <a className="mp-ipo-link"
      href="https://upstox.com/developer/api-documentation/authentication/" target="_blank" rel="noopener noreferrer">
      Upstox sign-in instructions
    </a>}</span>
    <button className="mp-ipo-control" type="button" onClick={retry}>Retry</button>
  </div>;
}
