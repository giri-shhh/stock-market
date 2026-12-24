import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePortfolioSession } from '../portfolio/PortfolioUnlock';
import { PortfolioError, portfolioSessionRequest } from '../portfolio/portfolioApi';
import type { Book, Command, Instrument, Mode } from './orders';
import type { NiftyOption } from '../market-pulse/niftyOptionChart';
import './orders.css';

const base = '/api/v1/portfolio/chart-orders';
type Account = { account: string; mode: Mode };
type Update = Partial<Book> & Account & { version: number; previous?: number };
export function mergeBook(book: Book | undefined, next: Update): Book {
  if (book && book.account === next.account && book.mode === next.mode) {
    if (book.version >= next.version) return book;
    if (next.previous === book.version) return { ...book, ...next };
  }
  if (!next.positions || !next.orders || !next.executions) throw Error('Refreshing order snapshot');
  return next as Book;
}

async function events(response: Response, receive: (update: Update) => void) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let watchdog = 0;
  try {
    for (;;) {
      watchdog = window.setTimeout(() => void reader.cancel().catch(() => {}), 35000);
      const { value, done } = await reader.read();
      clearTimeout(watchdog);
      if (done) throw Error('Order stream ended');
      buffer += value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).find(line => line.startsWith('data:'));
        if (data) receive(JSON.parse(data.slice(5)));
      }
    }
  } finally { clearTimeout(watchdog); await reader.cancel().catch(() => {}); }
}

export async function instrument(token: string, key: string, signal: AbortSignal): Promise<Instrument> {
  return (await portfolioSessionRequest(token, base + '/instrument?key=' + encodeURIComponent(key), { signal })).json();
}

function useSession(openOption?: (option: NiftyOption) => void) {
  const auth = usePortfolioSession();
  const { token, onExpired } = auth;
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [chosen, choose] = useState<Account>();
  const [book, publish] = useState<Book>();
  const [error, report] = useState('');
  const [generation, refresh] = useState(0);
  const current = useRef<Book | undefined>(undefined);
  const busy = useRef(false);
  const select = (account?: Account) => {
    current.current = undefined;
    publish(undefined);
    report('');
    choose(account);
  };
  const query = chosen && '?' + new URLSearchParams(chosen).toString();
  useEffect(() => {
    if (!token) {
      current.current = undefined;
      publish(undefined);
      choose(undefined);
      setAccounts([]);
      report('');
      return;
    }
    let timeout = 0;
    let delay = 1000;
    const controller = new AbortController();
    const { signal } = controller;
    async function connect() {
      try {
        if (!query) {
          const response = await portfolioSessionRequest(token!, base + '/accounts', { signal });
          const options: Account[] = await response.json();
          if (!signal.aborted) { setAccounts(options); select(options[0]); }
          return;
        }
        const response = await portfolioSessionRequest(token!, base + '/stream' + query, { signal });
        await events(response, next => {
          if (signal.aborted) return;
          if (next.account !== chosen?.account || next.mode !== chosen?.mode) throw Error('Account mismatch');
          current.current = mergeBook(current.current, next);
          publish(current.current);
          report('');
          delay = 1000;
        });
      } catch (failure) {
        if (signal.aborted) return;
        if (failure instanceof PortfolioError && failure.status === 401) {
          onExpired();
          select();
          return;
        }
        report(failure instanceof PortfolioError && [403, 502].includes(failure.status)
          ? failure.message : 'Orders disconnected · reconnecting');
        timeout = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      }
    }
    void connect();
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [token, query, generation, onExpired]);

  async function submit(command: Command) {
    if (!token || !query || !book || error || busy.current || book.version !== command.version)
      throw Error('Order state changed. Review the latest prices and quantities.');
    const original = current.current;
    busy.current = true;
    try {
      const response = await portfolioSessionRequest(token, base + '/command' + query, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
      }, 'Submission uncertain. Check orders before trading again.');
      const next: Book = await response.json();
      if (current.current === original && current.current?.mode === next.mode && current.current.account === next.account) {
        current.current = mergeBook(current.current, next);
        publish(current.current);
      }
    } catch (failure) {
      report('Reconciling orders');
      refresh(v => v + 1);
      throw failure;
    } finally { busy.current = false; }
  }
  return { auth, accounts, chosen, select, error, book: token ? book : undefined, submit, openOption };
}

const Context = createContext<ReturnType<typeof useSession> | null>(null);
export function OrderSession({ children, openOption }: { children: ReactNode; openOption?: (option: NiftyOption) => void }) {
  const session = useSession(openOption);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}
export const useOrders = () => useContext(Context)!;
