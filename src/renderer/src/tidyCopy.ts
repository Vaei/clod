const LIST_START = /^\s*(?:[-*•+]|\d+[.)]|[│|├└╰─>])\s/;

/**
 * Undoes how Claude lays text out in the terminal before it goes to the clipboard: Claude breaks lines itself at the
 * window edge, indents them, and pads rows with spaces. Rows that ran to the edge are joined back into one line;
 * blank lines, list items and rows that end short (code, deliberate breaks) stay as they are.
 *
 * `cols` is the terminal width and `startCol` the column the selection began at, since the first row may be partial.
 */
export function tidyCopy(text: string, cols: number, startCol = 0): string {
  const rows = text.split(/\r?\n/).map((r) => r.replace(/\s+$/, ''));
  if (rows.length < 2) return rows.join('\n');

  const indentOf = (r: string) => r.length - r.trimStart().length;
  const indents = rows.slice(1).filter((r) => r.trim()).map(indentOf);
  const common = indents.length ? Math.min(...indents) : 0;

  // How far right each row reached on screen, before removing the shared indent.
  const ends = rows.map((r, i) => (i === 0 ? startCol : 0) + r.length);
  const lines = rows.map((r, i) => (i === 0 ? r.slice(Math.min(common, indentOf(r))) : r.slice(common)));

  // Claude wraps a little short of the edge; a row this close to it was wrapped.
  const edge = cols - 3;
  const out: string[] = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const prev = out[out.length - 1];
    const firstWord = line.trimStart().split(/\s/)[0] ?? '';
    const wrapped =
      prev.trim() !== '' &&
      line.trim() !== '' &&
      !LIST_START.test(line) &&
      ends[i - 1] + 1 + firstWord.length > edge;
    if (wrapped) out[out.length - 1] = `${prev} ${line.trimStart()}`;
    else out.push(line);
  }
  return out.join('\n');
}
