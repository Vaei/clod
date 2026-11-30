import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm';

const api = window.clod;

/** A quoted absolute path (may hold spaces), a bare absolute path, or a relative-looking token. */
const CANDIDATE = /"([A-Za-z]:[\\/][^"]*)"|[A-Za-z]:[\\/][^\s"'`<>|*?()[\]{}]*|[\w.@~\\/-]+(?::\d+){0,2}/g;
const TRAILING = /[.,;:]+$/;
const LINE_SUFFIX = /(?::\d+){1,2}$/;
const LOOKS_LIKE_PATH = /[\\/]|\.[A-Za-z]\w*$/;
const MAX_PER_LINE = 24;

type Span = { start: number; text: string; path: string };

function candidates(line: string): Span[] {
  const spans: Span[] = [];
  for (const m of line.matchAll(CANDIDATE)) {
    const quoted = m[1];
    const text = quoted ?? m[0].replace(TRAILING, '');
    const path = text.replace(LINE_SUFFIX, '');
    if (!quoted && !/^[A-Za-z]:/.test(path) && !LOOKS_LIKE_PATH.test(path)) continue;
    spans.push({ start: m.index + (quoted ? 1 : 0), text, path });
    if (spans.length === MAX_PER_LINE) break;
  }
  return spans;
}

const DRAG_PX = 4;

/**
 * Tells a left click on a link from a drag that selects part of it, or a right click. xterm activates links on any
 * mouse up. Distance is checked as well as selection: a program that tracks the mouse selects text itself.
 */
export function linkClicks(term: Terminal, el: HTMLElement): (e: MouseEvent) => boolean {
  let downX = 0;
  let downY = 0;
  el.addEventListener(
    'mousedown',
    (e) => {
      downX = e.clientX;
      downY = e.clientY;
    },
    true
  );
  return (e) => e.button === 0 && !term.hasSelection() && Math.hypot(e.clientX - downX, e.clientY - downY) < DRAG_PX;
}

/**
 * Clicking opens files and folders named in the terminal. Paths resolve against the session's project and only
 * existing ones become links. A path the terminal wrapped over several rows is read as one.
 */
export function pathLinks(term: Terminal, projectPath: string, isClick: (e: MouseEvent) => boolean): ILinkProvider {
  return {
    provideLinks(row, callback) {
      const buffer = term.buffer.active;
      let first = row - 1;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
      let last = row - 1;
      while (buffer.getLine(last + 1)?.isWrapped) last++;

      const cols = term.cols;
      let line = '';
      for (let y = first; y <= last; y++) line += buffer.getLine(y)?.translateToString(y < last) ?? '';

      const spans = candidates(line);
      if (!spans.length) return callback(undefined);
      void api.resolvePaths(projectPath, spans.map((s) => s.path)).then((resolved) => {
        const links: ILink[] = [];
        spans.forEach((span, i) => {
          const full = resolved[i];
          if (!full) return;
          const end = span.start + span.text.length - 1;
          const startY = first + Math.floor(span.start / cols);
          const endY = first + Math.floor(end / cols);
          if (row - 1 < startY || row - 1 > endY) return;
          links.push({
            text: span.text,
            range: {
              start: { x: (span.start % cols) + 1, y: startY + 1 },
              end: { x: (end % cols) + 1, y: endY + 1 }
            },
            decorations: { pointerCursor: true, underline: true },
            activate: (e) => {
              if (isClick(e)) api.openPath(full);
            }
          });
        });
        callback(links.length ? links : undefined);
      });
    }
  };
}
