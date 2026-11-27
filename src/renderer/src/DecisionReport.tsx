import { label, type TermMeta } from './types';

export function DecisionReport({ term, onClose }: { term: TermMeta; onClose: () => void }): JSX.Element {
  const decisions = term.report ?? [];
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <h2 className="dialog-title">
          Decisions made unattended in {label(term)}
          <span className="dialog-count">{decisions.length}</span>
        </h2>
        {decisions.length ? (
          <ol className="decision-list">
            {decisions.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ol>
        ) : (
          <p className="dialog-note">Claude logged no decisions.</p>
        )}
        <div className="dialog-foot">
          <button className="queue-button" disabled={!decisions.length} onClick={() => window.clod.writeClipboard(decisions.map((d) => `- ${d}`).join('\n'))}>
            Copy as list
          </button>
          <button className="queue-button queue-primary" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
