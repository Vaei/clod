import { useState } from 'react';
import { clearScreenInput, screenInput } from './TerminalStage';
import { baseName, label, type TermMeta } from './types';

type Props = {
  term: TermMeta;
  terms: TermMeta[];
  onClose: () => void;
};

/** Default to the session most likely being waited on: one that is working, else the first other one. */
function defaultAfter(term: TermMeta, others: TermMeta[]): string {
  return (term.queued?.afterId ?? others.find((t) => t.status === 'working')?.id ?? others[0]?.id) || '';
}

export function QueuePanel({ term, terms, onClose }: Props): JSX.Element {
  const others = terms.filter((t) => t.id !== term.id && t.status !== 'ended' && t.status !== 'exited');
  const [afterId, setAfterId] = useState(() => defaultAfter(term, others));
  const [prompt, setPrompt] = useState(term.queued?.prompt ?? term.draft ?? '');
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState(() => screenInput(term.id));

  const takeTyped = () => {
    setPrompt((p) => (p.trim() ? `${p.trimEnd()}\n${typed}` : typed));
    clearScreenInput(term.id);
    setTyped('');
  };

  const submit = async () => {
    const problem = await window.clod.queuePrompt(term.id, afterId, prompt);
    if (problem) setError(problem);
    else onClose();
  };

  return (
    <div
      className="queue-panel"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
        else if (e.key === 'Enter' && e.ctrlKey) void submit();
      }}
    >
      <label className="queue-row">
        <span className="queue-label">Start after</span>
        {others.length ? (
          <select className="queue-select" value={afterId} onChange={(e) => setAfterId(e.target.value)}>
            {others.map((t) => (
              <option key={t.id} value={t.id}>
                {label(t)} ({baseName(t.projectPath)})
              </option>
            ))}
          </select>
        ) : (
          <span className="queue-none">No other session open. Start one, then queue this after it.</span>
        )}
      </label>
      <textarea
        className="queue-prompt"
        value={prompt}
        autoFocus
        rows={5}
        spellCheck={false}
        placeholder={`Prompt to send to ${label(term)} when that session finishes its turn`}
        onChange={(e) => setPrompt(e.target.value)}
      />
      {error && <div className="queue-error">{error}</div>}
      <div className="queue-actions">
        {term.queued && (
          <button
            className="queue-button queue-remove"
            onClick={() => {
              window.clod.unqueue(term.id);
              onClose();
            }}
          >
            Remove from queue
          </button>
        )}
        {!term.queued && term.draft && (
          <button
            className="queue-button queue-remove"
            title="Delete the prompt kept from the queue"
            onClick={() => {
              window.clod.discardDraft(term.id);
              onClose();
            }}
          >
            Discard
          </button>
        )}
        {typed && (
          <button
            className="queue-button"
            title="Move the prompt typed in the terminal into this box and clear it there"
            onClick={takeTyped}
          >
            Move typed prompt here
          </button>
        )}
        <span className="queue-hint">Ctrl+Enter to queue · Esc to cancel</span>
        <button className="queue-button" onClick={onClose}>
          Cancel
        </button>
        <button className="queue-button queue-primary" disabled={!afterId || !prompt.trim()} onClick={() => void submit()}>
          Queue
        </button>
      </div>
    </div>
  );
}
