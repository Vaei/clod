import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search';
import { fileUrlPath, linkClicks, pathLinks } from './pathLinks';
import { clearInput, deleteSelection, promptInput, promptText } from './promptEdit';
import { tidyCopy } from './tidyCopy';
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

type Entry = { term: Terminal; fit: FitAddon; search: SearchAddon; el: HTMLDivElement };

const FIND: ISearchOptions = {
  decorations: {
    matchBackground: '#4a4230',
    matchBorder: '#4a4230',
    matchOverviewRuler: '#8a7440',
    activeMatchBackground: '#9a7f3e',
    activeMatchBorder: '#eccf8c',
    activeMatchColorOverviewRuler: '#eccf8c'
  }
};

const screens = new Map<string, Terminal>();
const SPINNER_TOKENS = /\d+s\s*·\s*[↓↑]?\s*([\d.]+)(k?)\s*tokens/;
const SPINNER_SCAN_LINES = 30;

/**
 * The token count on Claude's own status line ("(20m 17s · 17.6k tokens)"), read from the rendered screen. It counts
 * while Claude streams, so it matches what the terminal shows; the transcript only has finished messages.
 */
// Claude's label for what is left: "1 shell", "1 shell, 2 monitors", "1 background agent", "1 MCP task" and so on.
const STILL_RUNNING = /\d+ [^·]*?(?= still running)/;
const DONE_LINE = /· done\b|still running/;
// Claude's footer under the prompt box while background work runs: "bypass permissions on · 1 shell, 1 monitor · ↓ to manage".
const FOOTER_RUNNING = /\d+ [^·]*?(?= · ↓ to manage)/;
const FOOTER_SCAN_LINES = 4;

/**
 * What Claude left running after its turn ended ("1 shell still running" on its last status line), so a session that
 * will carry on by itself does not read as idle. Only the most recent status line counts.
 */
export function screenBackground(id: string): string | undefined {
  const buffer = screens.get(id)?.buffer.active;
  if (!buffer) return undefined;
  // The footer sits below the cursor and stays current; the done line scrolls out of range under a long reply or recap.
  const last = buffer.length - 1;
  for (let y = last; y >= Math.max(0, last - FOOTER_SCAN_LINES); y--) {
    const running = FOOTER_RUNNING.exec(buffer.getLine(y)?.translateToString(true) ?? '')?.[0];
    if (running) return running;
  }
  const bottom = buffer.baseY + buffer.cursorY;
  for (let y = bottom; y >= Math.max(0, bottom - SPINNER_SCAN_LINES); y--) {
    const line = buffer.getLine(y)?.translateToString(true) ?? '';
    if (DONE_LINE.test(line)) return STILL_RUNNING.exec(line)?.[0];
  }
  return undefined;
}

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

/** What is typed in a session's Claude prompt box, or '' when it is empty. */
export function screenInput(id: string): string {
  const term = screens.get(id);
  return term ? promptInput(term) : '';
}

export function clearScreenInput(id: string): void {
  const term = screens.get(id);
  if (term) clearInput(term, (data) => api.input(id, data));
}

const TYPED_SETTLE_MS = 400;

/** Keeps the main process told what sits unsent in Claude's prompt box, so a restart can put it back. */
function reportTyped(term: Terminal, id: string): void {
  let timer = 0;
  let last = '';
  term.onWriteParsed(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      // With a menu or dialog up there is no prompt box, which says nothing about what is typed.
      const text = promptText(term);
      if (text === null || text === last) return;
      last = text;
      api.setTyped(id, text);
    }, TYPED_SETTLE_MS);
  });
}

/** Images go to Claude as Alt+V, its Windows image-paste key, so it reads the clipboard itself. */
function pasteInto(term: Terminal, id: string): void {
  void api.readClipboard().then(({ text, image, files }) => {
    if (text) term.paste(text);
    else if (image) api.input(id, String.fromCharCode(27) + 'v');
    else if (files.length) term.paste(files.map((f) => `"${f}"`).join(' '));
  });
}

/** Set from preferences: Shift+Enter carries a list's number or bullet onto the new line. */
let continueLists = true;
/** Set from preferences: copies undo Claude's line wrapping and padding. */
let tidyCopies = true;

/** Copies the selection, tidied unless `tidy` is false (Ctrl+Shift+C copies it exactly as shown), and says so. */
function copySelection(term: Terminal, tidy: boolean): void {
  const raw = term.getSelection();
  const startCol = term.getSelectionPosition()?.start.x ?? 0;
  api.writeClipboard(tidy && tidyCopies ? tidyCopy(raw, term.cols, startCol) : raw);
  window.dispatchEvent(new CustomEvent('clod:copied'));
}

// The terminal trims trailing spaces, so an empty item reads as the bare marker.
const LIST_ITEM = /^(\s*)(?:(\d+)([.)])|([-*•+]))(?:(\s+)(.*))?$/;
// Claude's prompt marks its first line with "❯ " and indents the rest by two spaces.
const PROMPT_PREFIX = /^(?:[❯›>]\s|\s\s)/;

type InputLine = { text: string; beforeCursor: number };

/** How long a line Clod wrote is trusted over the screen, which lags until Claude redraws. */
const ECHO_MS = 500;
/** The line the last Shift+Enter left the cursor on. Any other key drops it. */
let unechoed: { id: string; line: string; at: number } | null = null;

/**
 * The logical line the cursor is on, joining rows Claude word-wrapped. The buffer's own wrap flag is no use here:
 * ConPTY repaints rows padded to full width, which flags the row below as wrapped.
 */
function cursorLine(term: Terminal): InputLine {
  const buffer = term.buffer.active;
  const row = (y: number) => (buffer.getLine(y)?.translateToString(true) ?? '').trimEnd();
  const body = (y: number) => row(y).replace(PROMPT_PREFIX, '');
  let y = buffer.baseY + buffer.cursorY;
  let text = body(y);
  while (y > 0 && text && !LIST_ITEM.test(text) && !/^[❯›>]/.test(row(y))) {
    const above = row(y - 1);
    const firstWord = text.trimStart().split(/\s/, 1)[0];
    if (RULE.test(above) || above.length + 1 + firstWord.length < term.cols - 3) break;
    y--;
    text = `${body(y)} ${text}`;
  }
  return { text, beforeCursor: Math.max(0, buffer.cursorX - 2) };
}

type Renumber = { down: number; skip: number; width: number; num: number };

/**
 * The numbered items below the cursor's line that carry on its list (`indent`, counting from `num`), each with how
 * many screen rows below the cursor it starts. Empty when anything follows the cursor on its own row.
 */
function followingItems(term: Terminal, indent: string, num: number): Renumber[] {
  const buffer = term.buffer.active;
  const row = (y: number) => (buffer.getLine(y)?.translateToString(true) ?? '').trimEnd();
  const cursorY = buffer.baseY + buffer.cursorY;
  if (row(cursorY).length > buffer.cursorX) return [];
  const items: Renumber[] = [];
  let expected = num + 1;
  for (let y = cursorY + 1; y < buffer.length && !RULE.test(row(y)); y++) {
    const item = LIST_ITEM.exec(row(y).replace(PROMPT_PREFIX, ''));
    if (!item || item[1].length > indent.length) continue;
    if (item[1] !== indent || Number(item[2]) !== expected) break;
    items.push({ down: y - cursorY, skip: indent.length, width: item[2].length, num: expected + 1 });
    expected++;
  }
  return items;
}

/**
 * Keys that renumber `items` and bring the cursor back to column `col` of its row. Works from the bottom up, so a
 * number growing a digit and rewrapping its item cannot move the rows still to visit.
 */
function renumberKeys(items: Renumber[], col: number): string {
  const right = (n: number) => '\x1b[C'.repeat(n);
  let keys = '';
  let at = 0;
  for (const it of [...items].reverse()) {
    keys += (it.down > at ? '\x1b[B'.repeat(it.down - at) : '\x1b[A'.repeat(at - it.down)) + '\x01';
    keys += right(it.skip + it.width) + '\x7f'.repeat(it.width) + it.num;
    at = it.down;
  }
  return keys && `${keys}${'\x1b[A'.repeat(at)}\x01${right(col)}`;
}

/**
 * A new line in Claude's prompt (ESC+CR; plain CR would submit). After a list item it starts the next item; on an
 * empty item it removes the marker instead, ending the list.
 */
function newLine(term: Terminal, id: string): void {
  const send = (data: string, line: string) => {
    api.input(id, data);
    unechoed = { id, line, at: Date.now() };
  };
  const known = unechoed?.id === id && Date.now() - unechoed.at < ECHO_MS ? unechoed.line : null;
  const { text, beforeCursor } = known === null ? cursorLine(term) : { text: known, beforeCursor: known.length };
  const item = continueLists ? LIST_ITEM.exec(text) : null;
  if (!item) {
    send('\x1b\r', '');
    return;
  }
  const [, indent, num, delim, bullet, gap = ' ', rest = ''] = item;
  if (!rest.trim()) {
    send('\x7f'.repeat(beforeCursor), '');
    return;
  }
  const next = `${indent}${num ? `${Number(num) + 1}${delim}` : bullet}${gap}`;
  // The new item takes one row, so items further down shift by one along with the cursor.
  const renumber = num && known === null ? renumberKeys(followingItems(term, indent, Number(num)), next.length) : '';
  send(`\x1b\r${next}${renumber}`, next);
}

const SENT_PROMPT = /^[❯›>]\s\S/;
const RULE = /^\s*─{8,}/;

const rowText = (term: Terminal, y: number) => term.buffer.active.getLine(y)?.translateToString(true) ?? '';

/** Whether a prompt you sent starts on row `y`. The live prompt box sits under a rule; sent ones do not. */
function isSentPrompt(term: Terminal, y: number): boolean {
  return SENT_PROMPT.test(rowText(term, y)) && !RULE.test(rowText(term, y - 1));
}

function sentPrompts(term: Terminal): number[] {
  const rows: number[] = [];
  for (let y = 0; y < term.buffer.active.length; y++) if (isSentPrompt(term, y)) rows.push(y);
  return rows;
}

type Pinned = { y: number; text: string };

/** The sent prompt whose reply fills the top of the view, when the prompt itself has scrolled off. */
function pinnedPrompt(term: Terminal): Pinned | null {
  const top = term.buffer.active.viewportY;
  for (let y = top; y >= 0; y--) {
    if (!isSentPrompt(term, y)) continue;
    // A prompt on the top row is already in view; the bar would only cover it.
    return y === top ? null : { y, text: rowText(term, y).replace(PROMPT_PREFIX, '').trim() };
  }
  return null;
}

/** Scrolls to the sent prompt above or below the view's top row; past the last one is the bottom. */
function jumpPrompt(term: Terminal, up: boolean): void {
  const { viewportY, baseY } = term.buffer.active;
  const rows = sentPrompts(term);
  if (up) {
    const target = rows.filter((y) => y < viewportY).pop();
    if (target !== undefined) term.scrollToLine(target);
    return;
  }
  const target = rows.find((y) => y > viewportY && y < baseY);
  if (target !== undefined) term.scrollToLine(target);
  else term.scrollToBottom();
}

/**
 * Alt+PageUp/PageDown step through the prompts you sent, then the bottom.
 * Ctrl+C copies when text is selected and interrupts otherwise. Ctrl+V and Shift+Insert paste text, images and
 * copied files. Ctrl+Shift+C/V always copy/paste. Shift+Enter adds a line to Claude's prompt.
 * Ctrl+Z undoes the last edit to Claude's prompt.
 */
function terminalKey(term: Terminal, id: string, e: KeyboardEvent): boolean {
  const send = (data: string) => api.input(id, data);
  if (e.type === 'keydown' && e.key !== 'Shift' && !(e.key === 'Enter' && e.shiftKey)) unechoed = null;
  if ((e.key === 'PageUp' || e.key === 'PageDown') && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    if (e.type === 'keydown') jumpPrompt(term, e.key === 'PageUp');
    e.preventDefault();
    return false;
  }
  if (e.key === 'Backspace' && e.ctrlKey && e.shiftKey && !e.altKey) {
    if (e.type === 'keydown') clearInput(term, send);
    e.preventDefault();
    return false;
  }
  if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && term.hasSelection()) {
    if (e.type !== 'keydown') return false;
    if (deleteSelection(term, send)) {
      e.preventDefault();
      return false;
    }
    term.clearSelection();
    return true;
  }
  // Claude reads ESC+CR as a newline in its prompt; plain CR would submit.
  if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (e.type === 'keydown') newLine(term, id);
    e.preventDefault();
    return false;
  }
  // Claude's undo key is Ctrl+_ (0x1f); Ctrl+Z alone would send 0x1a, which it ignores.
  if (e.key.toLowerCase() === 'z' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
    if (e.type === 'keydown') send('\x1f');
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
      copySelection(term, !e.shiftKey);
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

type StageProps = {
  terms: TermMeta[];
  activeId: string | null;
  copyOnSelect: boolean;
  listContinuation: boolean;
  tidy: boolean;
  pinPrompt: boolean;
  onOpenLink: (url: string) => void;
};

export function TerminalStage({ terms, activeId, copyOnSelect, listContinuation, tidy, pinPrompt, onOpenLink }: StageProps): JSX.Element {
  continueLists = listContinuation;
  tidyCopies = tidy;
  const [copied, setCopied] = useState(0);
  const [pinned, setPinned] = useState<Pinned | null>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ index: number; count: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onCopied = () => setCopied((n) => n + 1);
    window.addEventListener('clod:copied', onCopied);
    return () => window.removeEventListener('clod:copied', onCopied);
  }, []);
  const copyOnSelectRef = useRef(copyOnSelect);
  copyOnSelectRef.current = copyOnSelect;
  const openLinkRef = useRef(onOpenLink);
  openLinkRef.current = onOpenLink;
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
        // Search highlights are decorations, which xterm still marks as proposed API.
        allowProposedApi: true,
        // xterm's own handler navigates a blank window, which the main process denies.
        linkHandler: {
          activate: (e, url) => {
            if (!isLinkClick(e)) return;
            const file = fileUrlPath(url);
            if (file) api.openPath(file);
            else openLinkRef.current(url);
          },
          hover: (_e, url) => (hoveredPath = fileUrlPath(url)),
          leave: () => (hoveredPath = null)
        },
        theme: THEME
      });
      const isLinkClick = linkClicks(term, el);
      let hoveredPath: string | null = null;

      const fit = new FitAddon();
      term.loadAddon(fit);
      const search = new SearchAddon();
      term.loadAddon(search);
      term.open(el);

      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // No GPU: xterm falls back to the canvas or DOM renderer.
      }

      term.registerLinkProvider(pathLinks(term, t.id, isLinkClick, (full) => (hoveredPath = full)));
      term.attachCustomKeyEventHandler((e) => terminalKey(term, t.id, e));
      term.onData((data) => api.input(t.id, data));
      reportTyped(term, t.id);

      let copyTimer = 0;
      term.onSelectionChange(() => {
        // Find selects each match it lands on; that should not overwrite the clipboard.
        if (!copyOnSelectRef.current || document.activeElement?.closest('.find-bar')) return;
        // Selection changes on every mouse move of a drag; copy once it settles.
        window.clearTimeout(copyTimer);
        copyTimer = window.setTimeout(() => {
          if (term.hasSelection()) copySelection(term, true);
        }, 150);
      });

      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        api.terminalMenu(t.id, term.hasSelection(), hoveredPath);
      });

      mapRef.current.set(t.id, { term, fit, search, el });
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
      if (action === 'copy' && term.hasSelection()) copySelection(term, true);
      else if (action === 'paste') pasteInto(term, id);
      else if (action === 'selectAll') term.selectAll();
      else if (action === 'clearInput') clearInput(term, (data) => api.input(id, data));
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

  useEffect(() => {
    setPinned(null);
    const term = activeId ? mapRef.current.get(activeId)?.term : undefined;
    if (!term || !pinPrompt) return;
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = pinnedPrompt(term);
        setPinned((prev) => (prev?.y === next?.y && prev?.text === next?.text ? prev : next));
      });
    };
    update();
    const scroll = term.onScroll(update);
    const write = term.onWriteParsed(update);
    return () => {
      scroll.dispose();
      write.dispose();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [activeId, pinPrompt, terms]);

  const activeEntry = () => (activeId ? mapRef.current.get(activeId) : undefined);

  // Ctrl+F from the terminal or the window chrome; the notes editor and other fields keep their own.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.key.toLowerCase() !== 'f') return;
      const field = (e.target as HTMLElement).closest?.('input, textarea, select, .cm-editor');
      if (field && !field.classList.contains('xterm-helper-textarea') && field !== findRef.current) return;
      if (!activeId) return;
      e.preventDefault();
      e.stopPropagation();
      setFinding(true);
      requestAnimationFrame(() => findRef.current?.select());
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeId]);

  // Searches from the bottom up, since the newest output is what you are most likely after.
  useEffect(() => {
    const entry = activeEntry();
    if (!finding || !entry) return;
    setFullscreen(entry.term.buffer.active.type === 'alternate');
    const buffer = entry.term.buffer.onBufferChange((b) => setFullscreen(b.type === 'alternate'));
    const results = entry.search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setFound({ index: resultIndex, count: resultCount })
    );
    if (query) entry.search.findPrevious(query, { ...FIND, incremental: true });
    else {
      entry.search.clearDecorations();
      setFound(null);
    }
    return () => {
      results.dispose();
      buffer.dispose();
      entry.search.clearDecorations();
    };
  }, [finding, query, activeId]);

  const step = (up: boolean) => {
    const entry = activeEntry();
    if (!entry || !query) return;
    if (up) entry.search.findPrevious(query, FIND);
    else entry.search.findNext(query, FIND);
  };

  const closeFind = () => {
    setFinding(false);
    setFound(null);
    activeEntry()?.term.focus();
  };

  const jumpToPinned = () => {
    const term = activeId ? mapRef.current.get(activeId)?.term : undefined;
    if (!term || !pinned) return;
    term.scrollToLine(pinned.y);
    term.focus();
  };

  return (
    <div className="stage" ref={hostRef}>
      {pinned && (
        <button type="button" className="pinned-prompt" title="Scroll to this prompt (Alt+PageUp)" onClick={jumpToPinned}>
          <span className="pinned-mark">❯</span>
          {pinned.text}
        </button>
      )}
      {finding && activeId && (
        <div className={`find-bar${pinned ? ' below-pin' : ''}`}>
          <input
            ref={findRef}
            className="find-input"
            value={query}
            placeholder="Find"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                step(!e.shiftKey);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                closeFind();
              }
            }}
          />
          <span className="find-count">
            {!query || !found ? '' : found.count === 0 ? 'No results' : found.index < 0 ? `${found.count}+` : `${found.index + 1} of ${found.count}`}
          </span>
          <button type="button" className="find-button" title="Older match (Enter)" disabled={!found?.count} onClick={() => step(true)}>
            <svg viewBox="0 0 12 12" width="12" height="12">
              <path d="M3 7.5 6 4.5l3 3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="find-button" title="Newer match (Shift+Enter)" disabled={!found?.count} onClick={() => step(false)}>
            <svg viewBox="0 0 12 12" width="12" height="12">
              <path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="find-button" title="Close (Esc)" onClick={closeFind}>
            <svg viewBox="0 0 12 12" width="12" height="12">
              <path d="M3.5 3.5l5 5M8.5 3.5l-5 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          {fullscreen && (
            <div className="find-note">
              Claude's fullscreen view: only what's on screen can be found. Turn on scrollback in Preferences, then start a new session.
            </div>
          )}
        </div>
      )}
      {copied > 0 && (
        <div key={copied} className="copy-toast" role="status">
          Copied
        </div>
      )}
    </div>
  );
}
