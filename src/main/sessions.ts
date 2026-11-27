import fs from 'node:fs';

export type TranscriptInfo = { title: string; error: boolean };

type CacheEntry = { size: number; mtimeMs: number; info: TranscriptInfo };

const TAIL_BYTES = 256 * 1024;
const cache = new Map<string, CacheEntry>();

function tailOf(file: string, size: number): string {
  const start = Math.max(0, size - TAIL_BYTES);
  const length = size - start;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Last record of a type wins. The tail ends with the most recent turns, so scanning backwards finds them first. */
function parse(text: string): TranscriptInfo {
  const lines = text.split(/\r?\n/);
  let title = '';
  let prompt = '';
  let error: boolean | null = null;

  for (let i = lines.length - 1; i >= 0 && (!title || error === null); i--) {
    const line = lines[i];
    if (line.length < 10 || line.charCodeAt(0) !== 123) continue;

    if (!title && line.includes('"type":"ai-title"')) {
      try {
        title = JSON.parse(line).aiTitle ?? '';
      } catch {
        // A truncated first line cannot be parsed, keep looking.
      }
    } else if (!prompt && line.includes('"type":"last-prompt"')) {
      try {
        prompt = JSON.parse(line).lastPrompt ?? '';
      } catch {
        // Same as above.
      }
    } else if (error === null && line.includes('"type":"assistant"')) {
      error = line.includes('"isApiErrorMessage":true');
    }
  }

  return { title: title || prompt.slice(0, 60), error: Boolean(error) };
}

export function transcriptInfo(file: string): TranscriptInfo | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.info;
  try {
    const info = parse(tailOf(file, stat.size));
    cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, info });
    return info;
  } catch {
    return null;
  }
}


/** Output tokens of the current turn, read incrementally from the bytes Claude appends to the transcript. */
export class TurnTokens {
  private offset = 0;
  private rest = '';
  private perMessage = new Map<string, number>();
  total = 0;

  constructor(private file: string) {
    try {
      this.offset = fs.statSync(file).size;
    } catch {
      this.offset = 0;
    }
  }

  poll(): number {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return this.total;
    }
    if (size <= this.offset) return this.total;
    const fd = fs.openSync(this.file, 'r');
    let chunk: string;
    try {
      const buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      chunk = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    this.offset = size;
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.includes('"type":"assistant"') || !line.includes('"output_tokens"')) continue;
      try {
        const message = JSON.parse(line).message;
        const tokens = message?.usage?.output_tokens;
        if (message?.id && typeof tokens === 'number') {
          this.perMessage.set(message.id, Math.max(tokens, this.perMessage.get(message.id) ?? 0));
        }
      } catch {
        // A record still being written; the rest arrives next poll.
      }
    }
    this.total = [...this.perMessage.values()].reduce((a, b) => a + b, 0);
    return this.total;
  }
}

export function transcriptSize(file?: string): number {
  if (!file) return 0;
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** The "Decision:" lines Claude wrote in its replies after byte `offset` of the transcript. */
export function decisionsSince(file: string, offset: number): string[] {
  let text: string;
  try {
    const size = fs.statSync(file).size;
    if (size <= offset) return [];
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }

  const found: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"type":"assistant"') || !line.includes('Decision')) continue;
    try {
      const content = JSON.parse(line).message?.content;
      for (const block of Array.isArray(content) ? content : []) {
        if (block?.type !== 'text') continue;
        for (const row of String(block.text).split('\n')) {
          const match = /^[\s*>-]*\**Decision:?\**:?\s*(.+)$/i.exec(row);
          if (match && !found.includes(match[1].trim())) found.push(match[1].trim());
        }
      }
    } catch {
      // Partial record at the end of the file.
    }
  }
  return found;
}

const ACTIVITY_BYTES = 1024 * 1024;

/** The last `turns` prompts with what Claude said and which tools it used, as plain text for the overseer. */
export function recentActivity(file: string, turns: number, maxChars = 8000): string {
  let text: string;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - ACTIVITY_BYTES);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 'No transcript yet.';
  }

  const blocks: string[][] = [];
  for (const line of text.split('\n')) {
    if (line.charCodeAt(0) !== 123) continue;
    let rec: { type?: string; isMeta?: boolean; message?: { content?: unknown } };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const content = rec.message?.content;
    if (rec.type === 'user' && !rec.isMeta && typeof content === 'string') {
      blocks.push([`USER: ${content}`]);
    } else if (rec.type === 'user' && !rec.isMeta && Array.isArray(content) && content.some((c) => c?.type === 'text')) {
      blocks.push([`USER: ${content.filter((c) => c?.type === 'text').map((c) => c.text).join(' ')}`]);
    } else if (rec.type === 'assistant' && Array.isArray(content) && blocks.length) {
      for (const c of content) {
        if (c?.type === 'text' && c.text?.trim()) blocks[blocks.length - 1].push(`CLAUDE: ${c.text.trim()}`);
        else if (c?.type === 'tool_use') blocks[blocks.length - 1].push(`[tool ${c.name}: ${JSON.stringify(c.input).slice(0, 160)}]`);
      }
    }
  }
  const out = blocks.slice(-Math.max(1, turns)).map((b) => b.join('\n')).join('\n\n---\n\n');
  return out.length > maxChars ? '…' + out.slice(out.length - maxChars) : out || 'No turns yet.';
}
