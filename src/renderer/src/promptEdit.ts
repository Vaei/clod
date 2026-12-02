import type { Terminal } from '@xterm/xterm';

const BACKSPACE = '\x7f';
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const RULE = /^\s*─{8,}/;
// Claude marks the prompt's first row with "❯ " and indents the rest by two spaces.
const PREFIX = 2;

type Row = { y: number; text: string; start: number; wrapped: boolean };

/**
 * Claude's prompt box as typed characters: the rows between its two rules, each mapped to where its text starts in the
 * input. A row that ran to the edge continues on the next with no character between; any other row ends in a newline.
 */
function promptRows(term: Terminal): Row[] | null {
  const buffer = term.buffer.active;
  const cursor = buffer.baseY + buffer.cursorY;
  const text = (y: number) => buffer.getLine(y)?.translateToString(true) ?? '';

  let top = cursor;
  while (top > 0 && !RULE.test(text(top - 1))) top--;
  if (!/^[❯›>]/.test(text(top))) return null;
  let bottom = cursor;
  while (bottom + 1 < buffer.length && !RULE.test(text(bottom + 1))) bottom++;

  const rows: Row[] = [];
  let offset = 0;
  for (let y = top; y <= bottom; y++) {
    const body = text(y).slice(PREFIX);
    const wrapped = PREFIX + body.length >= term.cols - 3 && y < bottom;
    rows.push({ y, text: body, start: offset, wrapped });
    offset += body.length + (wrapped ? 0 : 1);
  }
  return rows;
}

function offsetAt(rows: Row[], x: number, y: number): number | null {
  const row = rows.find((r) => r.y === y);
  if (!row) return null;
  return row.start + Math.max(0, Math.min(x - PREFIX, row.text.length));
}

function inputLength(rows: Row[]): number {
  const last = rows[rows.length - 1];
  return last ? last.start + last.text.length : 0;
}

/** Moves Claude's cursor to `target` and backspaces `count` characters before it. */
function deleteBefore(term: Terminal, rows: Row[], target: number, count: number, send: (data: string) => void): void {
  const buffer = term.buffer.active;
  const cursor = offsetAt(rows, buffer.cursorX, buffer.baseY + buffer.cursorY) ?? inputLength(rows);
  const move = target - cursor;
  send((move > 0 ? RIGHT : LEFT).repeat(Math.abs(move)) + BACKSPACE.repeat(count));
}

/**
 * Deletes the selected part of what you have typed, since the terminal selection is only visual and Claude would
 * otherwise delete one character. Returns false when the selection is not inside the prompt box.
 */
export function deleteSelection(term: Terminal, send: (data: string) => void): boolean {
  const range = term.getSelectionPosition();
  const rows = promptRows(term);
  if (!range || !rows) return false;
  // Both are buffer rows counted from the top of the scrollback.
  const start = offsetAt(rows, range.start.x, range.start.y);
  const end = offsetAt(rows, range.end.x, range.end.y);
  if (start === null || end === null || end <= start) return false;
  deleteBefore(term, rows, end, end - start, send);
  term.clearSelection();
  return true;
}

/** Whether the cell holds Claude's grey placeholder suggestion rather than typed text. */
function isPlaceholder(term: Terminal, x: number, y: number): boolean {
  const cell = term.buffer.active.getLine(y)?.getCell(x);
  return !!cell && (cell.isDim() !== 0 || (cell.isFgPalette() && cell.getFgColor() === 8));
}

/** What is typed in Claude's prompt box, or '' when it is empty. */
export function promptInput(term: Terminal): string {
  return promptText(term) ?? '';
}

/** What is typed in Claude's prompt box, or null when no prompt box is on screen. */
export function promptText(term: Terminal): string | null {
  const rows = promptRows(term);
  if (!rows) return null;
  if (!rows.length) return '';
  // The first cell may carry Claude's drawn cursor, so judge the placeholder by the second.
  if (isPlaceholder(term, PREFIX + 1, rows[0].y)) return '';
  return rows
    .map((r, i) => r.text + (r.wrapped || i === rows.length - 1 ? '' : '\n'))
    .join('')
    .trimEnd();
}

/** Empties Claude's prompt. */
export function clearInput(term: Terminal, send: (data: string) => void): void {
  const rows = promptRows(term);
  if (!rows) return;
  // Rows lose trailing spaces when read, so count generously: extra moves and deletes stop at the prompt's edges.
  const length = inputLength(rows) + rows.length * 2;
  send(RIGHT.repeat(length) + BACKSPACE.repeat(length));
}
