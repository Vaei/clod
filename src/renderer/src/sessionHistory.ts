import { useCallback, useEffect, useRef } from 'react';

/** Browser-style back/forward over the sessions visited, driven by the mouse's side buttons. */
export function useSessionHistory(
  activeId: string | null,
  setActiveId: (id: string) => void,
  exists: (id: string) => boolean
) {
  const back = useRef<string[]>([]);
  const forward = useRef<string[]>([]);
  const previous = useRef<string | null>(activeId);
  const stepping = useRef(false);

  useEffect(() => {
    const from = previous.current;
    previous.current = activeId;
    if (stepping.current) {
      stepping.current = false;
      return;
    }
    if (from && from !== activeId) {
      back.current.push(from);
      forward.current = [];
    }
  }, [activeId]);

  const step = useCallback(
    (delta: -1 | 1) => {
      const [source, target] = delta < 0 ? [back.current, forward.current] : [forward.current, back.current];
      let id: string | undefined;
      // Closed sessions stay in the stacks until a step passes over them.
      while ((id = source.pop()) !== undefined && (!exists(id) || id === previous.current));
      if (id === undefined) return;
      if (previous.current) target.push(previous.current);
      stepping.current = true;
      setActiveId(id);
    },
    [exists, setActiveId]
  );

  useEffect(() => {
    // Buttons 3 and 4 are the side buttons; mousedown is swallowed too so nothing else reacts to them.
    const onDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    const onUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      step(e.button === 3 ? -1 : 1);
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mouseup', onUp, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
    };
  }, [step]);
}
