import { useEffect, useState } from 'react';
import { screenTokens } from './TerminalStage';
import type { Prefs, TermMeta } from './types';

function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function count(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
}

/** " · 35s · 529 tokens" after Working, ticking each second; empty when both are switched off. */
export function TurnDetail({ term, prefs }: { term: TermMeta; prefs: Prefs | null }): JSX.Element | null {
  const showTime = prefs?.showElapsed !== false && term.turnStartedAt;
  const showTokens = prefs?.showTokens !== false && term.turnTokens !== undefined;
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!showTime && !showTokens) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [showTime, showTokens]);

  const tokens = screenTokens(term.id) ?? term.turnTokens;

  if (term.status !== 'working' || (!showTime && !showTokens)) return null;
  return (
    <span className="turn-detail">
      {showTime && ` · ${duration(now - term.turnStartedAt!)}`}
      {showTokens && tokens !== undefined && ` · ${count(tokens)} tokens`}
    </span>
  );
}
