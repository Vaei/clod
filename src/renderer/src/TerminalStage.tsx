import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import type { TermMeta } from './types';

const api = window.clod;

const THEME = {
  background: '#141519',
  foreground: '#c9cdd4',
  cursor: '#8b919c',
  cursorAccent: '#141519',
  selectionBackground: '#313743',
  black: '#1a1c21',
  red: '#e5675e',
  green: '#93bf86',
  yellow: '#d9bd7f',
  blue: '#7fa3dd',
  magenta: '#bd98d1',
  cyan: '#79c4bb',
  white: '#c9cdd4',
  brightBlack: '#5f6571',
  brightRed: '#f08077',
  brightGreen: '#a8d49a',
  brightYellow: '#eccf8c',
  brightBlue: '#96b6ea',
  brightMagenta: '#cbadd9',
  brightCyan: '#8bd7ce',
  brightWhite: '#e7eaf0'
};

type Entry = { term: Terminal; fit: FitAddon; el: HTMLDivElement };

const screens = new Map<string, Terminal>();
const SPINNER_TOKENS = /\d+s\s*·\s*[↓↑]?\s*([\d.]+)(k?)\s*tokens/;
const SPINNER_SCAN_LINES = 30;

/**
 * The token count on Claude's own status line ("(20m 17s · 17.6k tokens)"), read from the rendered screen. It counts
 * while Claude streams, so it matches what the terminal shows; the transcript only has finished messages.
 */
export function screenTokens(id: string): number | undefined {
  const buffer = screens.get(id)?.buffer.active;
  if (!buffer) return undefined;
  const bottom = buffer.baseY + buffer.cursorY;
  for (let y = bottom; y >= Math.max(0, bottom - SPINNER_SCAN_LINES); y--) {
    const match = SPINNER_TOKENS.exec(buffer.getLine(y)?.translateToString(true) ?? '');
    if (match) return Math.round(parseFloat(match[1]) * (match[2] ? 1000 : 1));
  }
  return undefined;
}

/** Images go to Claude as Alt+V, its Windows image-paste key, so it reads the clipboard itself. */
function pasteInto(term: Terminal, id: string): void {
  void api.readClipboard().then(({ text, image, files }) => {
    if (text) term.paste(text);
    else if (image) api.input(id, String.fromCharCode(27) + 'v');
    else if (files.length) term.paste(files.map((f) => `"${f}"`).join(' '));
  });
}

/**
 * Ctrl+C copies when text is selected and interrupts otherwise. Ctrl+V and Shift+Insert paste text, images and
 * copied files. Ctrl+Shift+C/V always copy/paste. Shift+Enter adds a line to Claude's prompt.
 */
function terminalKey(term: Terminal, id: string, e: KeyboardEvent): boolean {
  // Claude reads ESC+CR as a newline in its prompt; plain CR would submit.
  if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (e.type === 'keydown') api.input(id, '\x1b\r');
    e.preventDefault();
    return false;
  }
  const shiftInsert = e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'Insert';
  if (!shiftInsert && (!e.ctrlKey || e.altKey || e.metaKey)) return true;
  const key = e.key.toLowerCase();
  if (!shiftInsert && key !== 'c' && key !== 'v') return true;

  if (key === 'c') {
    if (!term.hasSelection()) return !e.shiftKey;
    if (e.type === 'keydown') {
      api.writeClipboard(term.getSelection());
      term.clearSelection();
    }
    e.preventDefault();
    return false;
  }

  // Without preventDefault the browser's own paste event would paste a second time.
  e.preventDefault();
  if (e.type === 'keydown') pasteInto(term, id);
  return false;
}

type StageProps = { terms: TermMeta[]; activeId: string | null; copyOnSelect: boolean };

export function TerminalStage({ terms, activeId, copyOnSelect }: StageProps): JSX.Element {
  const copyOnSelectRef = useRef(copyOnSelect);
  copyOnSelectRef.current = copyOnSelect;
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef(new Map<string, Entry>());
  const pendingRef = useRef(new Map<string, string[]>());

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const seen = new Set<string>();
    for (const t of terms) {
      seen.add(t.id);
      if (mapRef.current.has(t.id)) continue;

      const el = document.createElement('div');
      el.className = 'term-slot';
      host.appendChild(el);

      const term = new Terminal({
        fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
        fontSize: 13,
        lineHeight: 1.15,
        letterSpacing: 0,
        cursorBlink: true,
        cursorStyle: 'bar',
        scrollback: 4000,
        scrollOnUserInput: true,
        smoothScrollDuration: 0,
        fastScrollSensitivity: 5,
        windowsPty: { backend: 'conpty' },
        theme: THEME
      });

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);

      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // No GPU: xterm falls back to the canvas or DOM renderer.
      }

      term.attachCustomKeyEventHandler((e) => terminalKey(term, t.id, e));
      term.onData((data) => api.input(t.id, data));

      let copyTimer = 0;
      term.onSelectionChange(() => {
        if (!copyOnSelectRef.current) return;
        // Selection changes on every mouse move of a drag; copy once it settles.
        window.clearTimeout(copyTimer);
        copyTimer = window.setTimeout(() => {
          if (term.hasSelection()) api.writeClipboard(term.getSelection());
        }, 150);
      });

      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        api.terminalMenu(t.id, term.hasSelection());
      });

      mapRef.current.set(t.id, { term, fit, el });
      screens.set(t.id, term);

      const queued = pendingRef.current.get(t.id);
      if (queued) {
        for (const chunk of queued) term.write(chunk);
        pendingRef.current.delete(t.id);
      }
    }

    for (const [id, entry] of mapRef.current) {
      if (seen.has(id)) continue;
      screens.delete(id);
      entry.term.dispose();
      entry.el.remove();
      mapRef.current.delete(id);
    }
  }, [terms]);

  useEffect(() => {
    return api.onMenuAction(({ id, action }) => {
      const entry = mapRef.current.get(id);
      if (!entry) return;
      const { term } = entry;
      if (action === 'copy' && term.hasSelection()) api.writeClipboard(term.getSelection());
      else if (action === 'paste') pasteInto(term, id);
      else if (action === 'selectAll') term.selectAll();
      else if (action === 'clear') term.clear();
      else return;
      term.focus();
    });
  }, []);

  useEffect(() => {
    return api.onData(({ id, data }) => {
      const entry = mapRef.current.get(id);
      if (!entry) {
        const queued = pendingRef.current.get(id) ?? [];
        queued.push(data);
        pendingRef.current.set(id, queued);
        api.ack(id, data.length);
        return;
      }
      entry.term.write(data, () => api.ack(id, data.length));
    });
  }, []);

  useEffect(() => {
    for (const [id, entry] of mapRef.current) {
      entry.el.classList.toggle('active', id === activeId);
    }
    if (!activeId) return;
    const entry = mapRef.current.get(activeId);
    if (!entry) return;
    const frame = requestAnimationFrame(() => {
      try {
        entry.fit.fit();
      } catch {
        return;
      }
      api.resize(activeId, entry.term.cols, entry.term.rows);
      entry.term.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, terms.length]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!activeId) return;
        const entry = mapRef.current.get(activeId);
        if (!entry || !entry.el.classList.contains('active')) return;
        try {
          entry.fit.fit();
        } catch {
          return;
        }
        api.resize(activeId, entry.term.cols, entry.term.rows);
      });
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [activeId]);

  return <div className="stage" ref={hostRef} />;
}
