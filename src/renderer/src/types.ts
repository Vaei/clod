import type { ConfirmRequest, Note, PermissionMode, Prefs, SoundEvent, Status, TermMeta } from '../../shared/types';

export { noteOwner } from '../../shared/types';
export type { ConfirmRequest, Note, PermissionMode, Prefs, SoundEvent, Status, TermMeta };

declare global {
  interface Window {
    clod: import('../../shared/types').ClodApi;
  }
}

export function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function label(t: TermMeta): string {
  return t.name || (t.role === 'overseer' ? 'Overseer' : t.title) || 'New session';
}

export function statusText(t: TermMeta, all: TermMeta[], background?: string): string {
  const base = background && t.status !== 'working' && !needsYou(t) ? `Waiting on ${background}` : baseStatus(t, all);
  return t.unattended ? `Unattended · ${base}` : base;
}

function baseStatus(t: TermMeta, all: TermMeta[]): string {
  if (t.gate) return t.gate;
  if (t.interrupted && t.status === 'waiting') return 'Interrupted by restart';
  if (t.queued) {
    if (t.queued.blocked) return `Queued, blocked: ${t.queued.blocked}`;
    if (t.queued.ready) return 'Queued, sends when free';
    const after = all.find((o) => o.id === t.queued!.afterId);
    return `Queued after ${after ? label(after) : 'a closed session'}`;
  }
  if (t.error && t.status === 'waiting') return 'Error, needs you';
  if (t.status === 'waiting') return t.asking ? 'Needs your answer' : 'Finished';
  switch (t.status) {
    case 'working':
      return 'Working';
    case 'idle':
      return 'Idle';
    case 'starting':
      return 'Starting';
    case 'ended':
      return 'Claude exited';
    case 'exited':
      return 'Closed';
  }
}

/** waiting splits in two: blocked on you (asking or errored) or simply finished. */
export function needsYou(t: TermMeta): boolean {
  return t.status === 'waiting' && Boolean(t.asking || t.error || t.interrupted);
}
