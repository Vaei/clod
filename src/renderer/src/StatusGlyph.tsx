import type { TermMeta } from './types';

/** Shape carries the state as well as colour: spinner working, slow dim spinner background work, throbbing dot needs you, still dot finished, ring idle, bars queued, dash off. */
export function StatusGlyph({ term, background }: { term: TermMeta; background?: string }): JSX.Element {
  const kind =
    background && term.status !== 'working' && !(term.status === 'waiting' && (term.asking || term.error))
      ? 'background'
      : term.queued && term.status !== 'working'
      ? term.queued.blocked
        ? 'blocked'
        : 'queued'
      : term.status === 'waiting' && term.error
      ? 'error'
      : term.status === 'ended' || term.status === 'exited'
        ? 'off'
        : term.status === 'starting'
          ? 'idle'
          : term.status === 'waiting' && !term.asking && !term.interrupted
            ? 'done'
            : term.status;

  return (
    <span className={`status status-${kind}`} aria-hidden>
      {(kind === 'working' || kind === 'background') && (
        <svg viewBox="0 0 14 14" width="13" height="13">
          <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
          <path d="M7 2a5 5 0 0 1 5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )}
      {kind === 'error' && (
        <svg viewBox="0 0 12 12" width="10" height="10">
          <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}
