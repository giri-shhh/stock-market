import { Key } from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { errorText, lockPortfolio, unlockPortfolio } from './portfolioApi';

const portfolioExpired = 'Your portfolio session ended. Enter your PIN to unlock it again.';
const pinPattern = '[0-9]{4}';
const validPin = new RegExp(`^${pinPattern}$`);

export function usePortfolioSession({ onUnlocked, expiredMessage = portfolioExpired }: {
  onUnlocked?: (ownerKey: string) => void; expiredMessage?: string;
} = {}) {
  const [session, setSession] = useState<{ token: string; expiresAt: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const verifying = useRef(false);
  const [unlockError, setUnlockError] = useState('');
  const onExpired = useCallback(() => {
    setSession(null);
    setUnlockError(expiredMessage);
  }, [expiredMessage]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(onExpired, Math.max(0, session.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session, onExpired]);

  async function unlock(pin: string) {
    if (verifying.current) return;
    if (!validPin.test(pin)) {
      setUnlockError('Enter exactly four digits.');
      return;
    }
    verifying.current = true;
    setUnlocking(true);
    setUnlockError('');
    try {
      const { token, expiresInSeconds, ownerKey } = await unlockPortfolio(pin);
      setSession({ token, expiresAt: Date.now() + expiresInSeconds * 1000 });
      onUnlocked?.(ownerKey);
    } catch (failure) {
      setUnlockError(errorText(failure));
    } finally {
      verifying.current = false;
      setUnlocking(false);
    }
  }

  function signOut() {
    if (session) void lockPortfolio(session.token).catch(() => undefined);
    setSession(null);
  }

  return { token: session?.token ?? null, unlocking, unlockError, unlock, onExpired, signOut };
}

export function PortfolioUnlock({ title, description, buttonLabel, unlocking, unlockError, unlock, autoUnlock = false }: {
  title: string; description: string; buttonLabel: string; unlocking: boolean; unlockError: string;
  unlock: (pin: string) => Promise<void>;
  autoUnlock?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (autoUnlock && !unlocking) input.current?.focus();
  }, [autoUnlock, unlocking]);

  function submitPin(value: string) {
    setPin('');
    void unlock(value);
  }

  return <section className="pf-panel pf-unlock" aria-labelledby={id + '-heading'}>
    <div className="pf-unlock-icon"><Key size={25} aria-hidden="true" /></div>
    <h2 id={id + '-heading'}>{title}</h2>
    <p id={id + '-description'}>{description}</p>
    <form method="post" onSubmit={(event) => {
      event.preventDefault();
      if (!unlocking) submitPin(pin);
    }}>
      <label htmlFor={id}>Portfolio PIN</label>
      <input ref={input} type="password" name="pin" id={id} inputMode="numeric" autoComplete="off"
        aria-describedby={id + '-description'} pattern={pinPattern} maxLength={4} required readOnly={unlocking} value={pin}
        onChange={({ currentTarget }) => {
          const value = currentTarget.value;
          if (autoUnlock && !unlocking && validPin.test(value)) submitPin(value);
          else setPin(value);
        }} />
      {unlockError && <p className="pf-message pf-message--error" role="alert">{unlockError}</p>}
      {autoUnlock && <span className="mp-sr-only" role="status">{unlocking ? 'Checking PIN…' : ''}</span>}
      <button type="submit" className="pf-button pf-button--primary" disabled={unlocking}>
        {unlocking ? 'Unlocking…' : buttonLabel}
      </button>
    </form>
  </section>;
}
