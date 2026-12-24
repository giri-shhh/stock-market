import { useEffect, useRef, useState } from 'react';
import { PencilSimple, SlidersHorizontal } from '@phosphor-icons/react';
import { request, type Session, type Fields, type Edit, type Trade } from './journal';

const defaults = [
  'Followed trading plan',
  'Respected stop-loss',
  'Stayed within daily risk limit',
  'Waited for confirmation',
  'Avoided revenge trading',
  'Avoided overtrading',
  'Used planned position size',
  'Completed post-market review',
];
const reflection = {
  entryReason: 'Entry reason',
  exitReason: 'Exit reason',
  well: 'What went well',
  wrong: 'What went wrong',
  improvement: 'What could improve',
  strategy: 'Strategy',
  setup: 'Setup',
  market: 'Market condition',
  before: 'Emotion before',
  during: 'Emotion during',
  after: 'Emotion after',
  mistakes: 'Mistakes',
  tags: 'Custom tags',
  rating: 'Quality · 1–5',
  stop: 'Planned stop-loss',
  target: 'Planned target',
  notes: 'Additional notes',
};
const suggestions = [
  'Confident',
  'Patient',
  'Fearful',
  'Greedy',
  'FOMO',
  'Revenge trading',
  'Overconfident',
  'Disciplined',
  'Hesitant',
];
const mistakes = [
  'Early entry',
  'Late entry',
  'Early exit',
  'Late exit',
  'Oversized position',
  'Ignored stop-loss',
  'Moved stop-loss',
  'Chased breakout',
  'Overtrading',
  'No confirmation',
  'Against trend',
];

export function Editor({
  session,
  initial,
  action,
  labels,
  title,
  done,
}: {
  session: Session;
  initial: Edit;
  action: string;
  labels: Fields;
  title: string;
  done: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const saved = useRef(initial);
  const [draft, change] = useState(initial.fields);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const dirty = draft !== saved.current.fields;
  async function save(close: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage('Saving…');
    try {
      const updated = await request<Edit>(session, action, { ...saved.current, fields: draft });
      saved.current = { ...updated, fields: draft };
      setMessage('Saved');
      if (close) {
        dialog.current?.close();
        done();
      }
    } catch (e) {
      setMessage('Save failed · ' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    const timeout =
      action === 'reflection' && !busy && !message.startsWith('Save failed')
        ? window.setTimeout(() => void save(false), 1200)
        : undefined;
    return () => {
      clearTimeout(timeout);
      window.removeEventListener('beforeunload', warn);
    };
  });
  function dismiss() {
    if (busy || (dirty && !window.confirm('Discard unsaved changes?'))) return;
    dialog.current?.close();
    change(saved.current.fields);
    setMessage('');
    if (saved.current.version !== initial.version) done();
  }
  return (
    <>
      <button title={title} aria-label={title} onClick={() => dialog.current?.showModal()}>
        <PencilSimple size={18} />
        {action !== 'reflection' && title}
      </button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault();
          dismiss();
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(true);
          }}
        >
          <h2>{title}</h2>
          <div className="j-form">
            {Object.entries(labels).map(([key, name]) => {
              const numeric = ['stop', 'target', 'rating'].includes(key);
              const list = ['before', 'during', 'after'].includes(key)
                ? suggestions
                : key === 'mistakes'
                  ? mistakes
                  : null;
              const props = {
                value: draft[key] ?? '',
                onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                  change({ ...draft, [key]: e.target.value });
                  setMessage('');
                },
                maxLength: 8000,
                required: key === 'name',
              };
              return (
                <label key={key}>
                  {name}
                  {numeric || list || ['setup', 'strategy', 'tags', 'name'].includes(key) ? (
                    <input
                      {...props}
                      type={numeric ? 'number' : 'text'}
                      min={key === 'rating' ? 1 : 0}
                      max={key === 'rating' ? 5 : undefined}
                      step={key === 'rating' ? 1 : 'any'}
                      list={list ? 'j-' + key : undefined}
                    />
                  ) : (
                    <textarea {...props} />
                  )}
                  {list && (
                    <datalist id={'j-' + key}>
                      {list.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </datalist>
                  )}
                </label>
              );
            })}
          </div>
          <footer>
            <small role="status">{message}</small>
            <button type="button" onClick={dismiss}>
              Close
            </button>
            <button disabled={busy} className="pf-button pf-button--primary">
              Save
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}

export function JournalTradeReflection({
  session,
  trade,
  refresh,
}: {
  session: Session;
  trade?: Trade;
  refresh: () => void;
}) {
  const f = trade?.fields || {};
  return (
    <article className="j-card">
      <div className="j-line">
        <h2>Trade reflection</h2>
        {trade && (
          <Editor
            session={session}
            initial={trade}
            labels={reflection}
            action="reflection"
            title="Edit reflection"
            done={refresh}
          />
        )}
      </div>
      <p>
        {f.notes ||
          f.entryReason ||
          f.well ||
          f.improvement ||
          (trade ? 'Record what went well and what to change.' : 'Select a trade to add a reflection.')}
      </p>
      {[f.strategy, f.setup, f.before, f.during, f.after, f.mistakes, f.tags].filter(Boolean).map((tag, i) => (
        <span className="j-tag" key={i}>
          {tag}
        </span>
      ))}
    </article>
  );
}

export function useReview(session: Session, initial: Edit, prefs: Edit, refresh: () => void) {
  const [review, set] = useState(initial);
  const [template, setTemplate] = useState(prefs);
  const [busy, saving] = useState(false);
  const [status, message] = useState('');
  const fields = review.fields;
  const items = (fields.items ?? template.fields.items ?? defaults.join('\n')).split('\n').filter(Boolean);
  const checked = (fields.checked || '').split('\n').filter((x) => x && items.includes(x));
  async function update(patch: Fields, asDefault = false) {
    if (busy) return;
    const next = { ...review, fields: { ...fields, items: items.join('\n'), ...patch } };
    saving(true);
    message('Saving…');
    set(next);
    try {
      const saved = await request<Edit>(session, 'review', next);
      set(saved);
      refresh();
      if (asDefault) {
        try {
          setTemplate(
            await request<Edit>(session, 'preferences', { ...template, fields: { items: next.fields.items } }),
          );
        } catch {
          message('Day saved. Could not update defaults.');
          return;
        }
      }
      message('Saved');
    } catch (e) {
      set(review);
      message((e as Error).message);
    } finally {
      saving(false);
    }
  }
  return { fields, items, checked, update, busy, status };
}

export function JournalDailyChecklist({ review }: { review: ReturnType<typeof useReview> }) {
  const { items, checked, busy, status, update } = review;
  const dialog = useRef<HTMLDialogElement>(null);
  const percent = items.length ? Math.round((checked.length * 100) / items.length) : 0;
  return (
    <article className="j-card">
      <div className="j-line">
        <h2>Daily checklist</h2>
        <small>{status}</small>
        <button title="Configure checklist" onClick={() => dialog.current?.showModal()}>
          <SlidersHorizontal size={18} />
        </button>
        <span
          className="j-ring"
          title={percent + '% discipline'}
          style={{ background: 'conic-gradient(var(--pf-accent) ' + percent + '%,var(--pf-line) 0)' }}
        />
        {checked.length}/{items.length}
      </div>
      {items.map((item) => (
        <label key={item} className="j-check">
          <input
            type="checkbox"
            disabled={busy}
            checked={checked.includes(item)}
            onChange={(e) =>
              update({
                checked: (e.target.checked ? [...checked, item] : checked.filter((x) => x !== item)).join('\n'),
              })
            }
          />
          {item}
        </label>
      ))}
      <dialog ref={dialog}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const lines = [
              ...new Set(
                String(data.get('items'))
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean),
              ),
            ];
            void update(
              { items: lines.join('\n'), checked: checked.filter((x) => lines.includes(x)).join('\n') },
              data.has('template'),
            );
            dialog.current?.close();
          }}
        >
          <h2>Daily checklist</h2>
          <p>Add, remove or reorder lines. One item per line.</p>
          <textarea name="items" rows={10} defaultValue={items.join('\n')} />
          <label>
            <input type="checkbox" name="template" /> Use as default for new days
          </label>
          <footer>
            <button
              type="button"
              onClick={() => {
                void update({ checked: '' });
                dialog.current?.close();
              }}
            >
              Reset progress
            </button>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="pf-button pf-button--primary" disabled={busy}>
              Save
            </button>
          </footer>
        </form>
      </dialog>
    </article>
  );
}
