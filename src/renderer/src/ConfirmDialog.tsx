import { useCallback, useEffect, useState } from 'react';
import type { ConfirmRequest } from './types';

/** `onDontAsk` adds a "Don't ask again" checkbox, and runs when the question is confirmed with it ticked. */
type Ask = ConfirmRequest & { onDontAsk?: () => void };
type Pending = Ask & { resolve: (ok: boolean) => void };

/** Asks a yes/no question in Clod's own dialog. Requests from the main process arrive through onConfirm. */
export function useConfirm(): { ask: (req: Ask) => Promise<boolean>; dialog: JSX.Element | null } {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [dontAsk, setDontAsk] = useState(false);

  const ask = useCallback((req: Ask) => new Promise<boolean>((resolve) => setQueue((q) => [...q, { ...req, resolve }])), []);

  useEffect(
    () =>
      window.clod.onConfirm(({ id, ...req }) => {
        void ask(req).then((ok) => window.clod.answerConfirm(id, ok));
      }),
    [ask]
  );

  const current = queue[0];
  const answer = (ok: boolean) => {
    if (ok && dontAsk) current.onDontAsk?.();
    setDontAsk(false);
    current.resolve(ok);
    setQueue((q) => q.slice(1));
  };

  const dialog = current ? (
    <div className="overlay" onMouseDown={() => answer(false)}>
      <div
        className="dialog confirm-dialog"
        role="alertdialog"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') answer(false);
        }}
      >
        <h2 className="dialog-title">{current.title}</h2>
        {current.detail && <p className="confirm-detail">{current.detail}</p>}
        <div className="confirm-foot">
          {current.onDontAsk && (
            <label className="pref-check">
              <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
              Don't ask again
            </label>
          )}
          <button className="queue-button" autoFocus onClick={() => answer(false)}>
            Cancel
          </button>
          <button className={`queue-button ${current.danger ? 'queue-danger' : 'queue-primary'}`} onClick={() => answer(true)}>
            {current.confirm}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return { ask, dialog };
}
