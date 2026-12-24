import { ChatCircle, PaperPlaneTilt, Sparkle, Stop, X } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/common/Button';
import { useDialog } from '@/components/common/useDialog';
import { PortfolioError } from '@/features/portfolio/portfolioApi';
import { PortfolioUnlock, usePortfolioSession } from '@/features/portfolio/PortfolioUnlock';
import { ChatStreamError, marketChatMessageLimit, streamMarketChat } from './marketChatApi';
import '@/styles/market-pulse-chat.css';

type ReplyState = 'streaming' | 'complete' | 'stopped' | 'interrupted';
type Turn = { id: number; user: string; assistant: string; state: ReplyState };

export function MarketChat() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const owner = useRef<string | null>(null);
  const conversation = useRef<string | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const nextTurn = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const panel = useDialog<HTMLDivElement>(open, () => setOpen(false), { lockScroll: false });
  const { token, unlocking, unlockError, unlock, onExpired } = usePortfolioSession({
    expiredMessage: 'Your session ended. Enter your PIN to continue chatting.',
    onUnlocked: (key) => {
      if (owner.current === key) return;
      owner.current = key;
      request.current?.abort();
      conversation.current = undefined;
      setTurns([]);
      setDraft('');
      setError('');
    },
  });

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!token) request.current?.abort();
  }, [token]);
  useEffect(() => {
    if (open && followReply.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [open, token, turns, error]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!token || !message || request.current) return;
    const controller = new AbortController();
    const turnId = ++nextTurn.current;
    request.current = controller;
    followReply.current = true;
    setDraft('');
    setError('');
    setSending(true);
    setTurns((current) => [...current, { id: turnId, user: message, assistant: '', state: 'streaming' }]);
    const updateReply = (update: (turn: Turn) => Turn) =>
      setTurns((current) => current.map((turn) => turn.id === turnId ? update(turn) : turn));
    try {
      await streamMarketChat(token, message, conversation.current, controller.signal, {
        onStart: (conversationId) => { conversation.current = conversationId; },
        onDelta: (text) => updateReply((turn) => ({ ...turn, assistant: turn.assistant + text })),
      });
      updateReply((turn) => ({ ...turn, state: 'complete' }));
    } catch (failure) {
      if (controller.signal.aborted) {
        updateReply((turn) => ({ ...turn, state: 'stopped' }));
      } else if (failure instanceof PortfolioError && failure.status === 401) {
        setTurns((current) => current.filter(({ id }) => id !== turnId));
        setDraft((current) => current || message);
        onExpired();
      } else if (failure instanceof PortfolioError && failure.status === 404 && conversation.current) {
        conversation.current = undefined;
        setTurns([]);
        setDraft((current) => current || message);
        setError('This conversation is unavailable. Send your message to start a new chat.');
      } else {
        updateReply((turn) => ({ ...turn, state: 'interrupted' }));
        setError(failure instanceof ChatStreamError || failure instanceof PortfolioError
          ? failure.message : 'Unable to reach Market Pulse AI. Please try again.');
      }
    } finally {
      request.current = null;
      setSending(false);
    }
  }

  return <div className="mp-chat">
    {open && <div className="mp-chat-panel" id={id} role="dialog" aria-labelledby={`${id}-title`} ref={panel} tabIndex={-1}>
      <header className="mp-chat-header">
        <h2 id={`${id}-title`}><Sparkle size={22} weight="fill" aria-hidden="true" /> Market Pulse AI</h2>
        <Button type="button" size="S" intent="tertiary" className="mp-chat-close" aria-label="Close chat"
          onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></Button>
      </header>
      {token ? <>
        <div className="mp-chat-transcript" aria-label="Conversation" ref={transcript} onScroll={({ currentTarget }) => {
          followReply.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 32;
        }}>
          {turns.length === 0 && <p className="mp-chat-empty">Ask about markets, trading terms, or a chart you describe.</p>}
          {turns.map((turn) => <div className="mp-chat-turn" key={turn.id}>
            <p className="mp-chat-user"><span className="mp-sr-only">You: </span>{turn.user}</p>
            {(turn.assistant || turn.state === 'streaming' || turn.state === 'stopped') &&
              <div className="mp-chat-assistant">
                <Sparkle size={18} weight="fill" aria-hidden="true" />
                <div className="mp-chat-bubble">
                  {turn.assistant && <p><span className="mp-sr-only">Market Pulse AI: </span>{turn.assistant}</p>}
                  {turn.state === 'streaming' && !turn.assistant && <small role="status">Thinking…</small>}
                  {turn.state === 'stopped' && <small role="status">Reply stopped.</small>}
                  {turn.state === 'interrupted' && <small>Incomplete reply.</small>}
                </div>
              </div>}
          </div>)}
        </div>
        {error && <p className="mp-chat-error" role="alert">{error}</p>}
        <form className="mp-chat-composer" onSubmit={(event) => void send(event)}>
          <label className="mp-sr-only" htmlFor={`${id}-message`}>Message</label>
          <textarea id={`${id}-message`} value={draft} maxLength={marketChatMessageLimit} rows={1}
            placeholder="Ask about markets…" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!sending) event.currentTarget.form?.requestSubmit();
              }
            }} />
          {sending
            ? <Button type="button" size="S" className="mp-chat-action" aria-label="Stop reply"
              onClick={() => request.current?.abort()}><Stop size={18} weight="fill" aria-hidden="true" /></Button>
            : <Button type="submit" size="S" className="mp-chat-action" aria-label="Send message" disabled={!draft.trim()}>
              <PaperPlaneTilt size={18} weight="bold" aria-hidden="true" />
            </Button>}
        </form>
      </> : <PortfolioUnlock title="Unlock chat" description="Use your Market Pulse portfolio PIN to open a private chat."
        buttonLabel="Unlock chat" {...{ unlocking, unlockError, unlock }} />}
    </div>}
    <Button type="button" className="mp-chat-trigger" aria-label={open ? 'Hide Market Pulse AI' : 'Open Market Pulse AI'}
      aria-expanded={open} aria-controls={open ? id : undefined} aria-haspopup="dialog" onClick={() => setOpen((current) => !current)}>
      <ChatCircle size={27} weight="bold" aria-hidden="true" />
      <Sparkle size={14} weight="fill" aria-hidden="true" />
    </Button>
  </div>;
}
