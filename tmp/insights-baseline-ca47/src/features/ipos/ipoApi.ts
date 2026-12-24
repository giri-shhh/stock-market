import { portfolioRequest } from '@/features/portfolio/portfolioApi';
import { useEffect, useState } from 'react';

export type Lifecycle = 'open' | 'upcoming' | 'closed' | 'listed';
export type IssueType = 'regular' | 'sme';
export type Page<T> = { items: T[]; page: number; totalPages: number; totalRecords: number; partial: boolean };

export type Ipo = {
  id: string; name: string | null; symbol: string | null; industry: string | null;
  status: Lifecycle | null; issueType: IssueType | null;
  minimumPrice: string | null; maximumPrice: string | null;
  biddingStart: string | null; biddingEnd: string | null; totalSubscription: string | null;
};

export type Detail = {
  ipo: Ipo; lotSize: number | null; minimumQuantity: number | null; minimumBid: string | null;
  issueSizeCrores: string | null; exchanges: string[]; dailyStartTime: string | null; dailyEndTime: string | null;
  allotmentDate: string | null; listingDate: string | null; listingPrice: string | null;
  registrar: {
    name: string | null; website: string | null; contactName: string | null;
    email: string | null; phone: string | null; allotmentUrl: string | null;
  } | null;
  rhpUrl: string | null; drhpUrl: string | null;
};

export type Application = {
  orderId: string; ipoId: string | null; symbol: string | null; issueType: IssueType | null;
  createdDate: string | null;
  status: 'AWAITING_MANDATE' | 'PENDING_ALLOTMENT' | 'ALLOTTED' | 'NOT_ALLOTTED' | 'CANCELLED' | 'UNKNOWN';
  mandate: 'PENDING' | 'APPROVED' | 'UNKNOWN';
  bidQuantities: number[]; unitsAllotted: number | null;
};

export class IpoRequestError extends Error {
  constructor(public status: number) { super('IPO data is unavailable.'); }
}

export function ipoUrl(id: string) {
  return `/ipos?${new URLSearchParams({ ipo: id })}`;
}

export function useIpoResource<T>(path: string | null, session?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    path: string; session?: string; revision: number; value?: T; error?: unknown;
  }>();

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = async () => {
      if (session !== undefined) return portfolioRequest<T>(session, path, { signal });
      const response = await fetch('/api/v1/market/ipos' + path, { signal, cache: 'no-store', redirect: 'error' });
      if (!response.ok) throw new IpoRequestError(response.status);
      return await response.json() as T;
    };
    request().then((value) => {
      if (!signal.aborted) setResult({ path, session, revision, value });
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({ path, session, revision, error });
    });
    return () => controller.abort();
  }, [path, session, revision]);

  const current = result && result.path === path && result.session === session && result.revision === revision ? result : undefined;
  return { value: current?.value, error: current?.error, retry: () => setRevision((value) => value + 1) };
}
