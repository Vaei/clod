import { useCallback, useEffect, useRef, useState } from 'react';
import { playSound } from './sounds';
import { needsYou, type Prefs, type SoundEvent, type TermMeta } from './types';

/**
 * Sounds and screen flashes for sessions that need you. One blocked on you (a question, a permission prompt, an error)
 * keeps dinging on the reminder interval until you have looked at it: the window focused with that session active.
 */
export function useAttention(terms: TermMeta[], activeId: string | null, prefs: Prefs | null) {
  const [flash, setFlash] = useState(0);
  // Waiting sessions you have not looked at yet, with when each last dinged.
  const unseen = useRef(new Map<string, number>());
  const termsRef = useRef(terms);
  termsRef.current = terms;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  const looking = (id: string) => document.hasFocus() && activeRef.current === id;

  const alert = useCallback((event: SoundEvent, withFlash: boolean) => {
    const p = prefsRef.current;
    if (!p) return;
    if (p.sounds[event].enabled) void playSound(p.sounds[event].sound, p);
    if (withFlash && p.flashScreen) setFlash((k) => k + 1);
  }, []);

  const onEvent = useCallback(
    (term: TermMeta, event: SoundEvent) => {
      const seen = looking(term.id);
      // Only a session that cannot go on without you keeps reminding; a finished one sounds once.
      const blocked = needsYou(term) || event === 'stopped';
      if (blocked && !seen) unseen.current.set(term.id, Date.now());
      alert(event, blocked && !seen);
    },
    [alert]
  );

  // Finished sessions you have looked at; they clear to idle once you move on, so "Finished" means unread.
  const viewed = useRef(new Set<string>());

  useEffect(() => {
    const markSeen = () => {
      const id = activeRef.current;
      if (!id || !document.hasFocus()) return;
      unseen.current.delete(id);
      const term = termsRef.current.find((t) => t.id === id);
      if (term?.status === 'waiting' && !needsYou(term)) viewed.current.add(id);
    };
    const leave = () => {
      for (const id of viewed.current) window.clod.markSeen(id);
      viewed.current.clear();
    };
    markSeen();
    window.addEventListener('focus', markSeen);
    window.addEventListener('blur', leave);
    return () => {
      window.removeEventListener('focus', markSeen);
      window.removeEventListener('blur', leave);
      leave();
    };
  }, [activeId]);

  // A session that finishes while you are looking at it counts as viewed too.
  useEffect(() => {
    const term = terms.find((t) => t.id === activeId);
    if (term?.status === 'waiting' && !needsYou(term) && document.hasFocus()) viewed.current.add(term.id);
  }, [terms, activeId]);

  useEffect(() => {
    const timer = setInterval(() => {
      const p = prefsRef.current;
      const now = Date.now();
      let due: TermMeta | null = null;
      for (const [id, last] of unseen.current) {
        const term = termsRef.current.find((t) => t.id === id);
        if (!term || !(needsYou(term) || term.queued?.blocked) || looking(id)) {
          unseen.current.delete(id);
          continue;
        }
        if (p?.reminder.enabled && now - last >= p.reminder.intervalSec * 1000) {
          unseen.current.set(id, now);
          due ??= term;
        }
      }
      // One ding per tick however many sessions are due.
      if (due) alert(due.asking ? 'question' : 'stopped', true);
    }, 1000);
    return () => clearInterval(timer);
  }, [alert]);

  const overlay = flash ? <div key={flash} className="attention-flash" aria-hidden /> : null;
  return { onEvent, overlay };
}
