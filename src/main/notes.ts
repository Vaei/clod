import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Note } from '../shared/types';

const SAVE_DELAY_MS = 400;
const STALE_MS = 60 * 24 * 60 * 60 * 1000;

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The notes pane's tabs, kept in one file so shared tabs outlive every session. */
export class NotesStore {
  private notes: Note[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (Array.isArray(raw)) this.notes = raw.filter((n) => n && typeof n.id === 'string' && typeof n.text === 'string');
    } catch {
      // No notes yet.
    }
    const now = Date.now();
    this.notes = this.notes
      // Terminal ids restart every launch, so a tab still keyed to one would land on an unrelated session.
      .map((n) => (n.owner && /^t\d+$/.test(n.owner) ? { ...n, owner: undefined } : n))
      // Session tabs of a session nobody resumed for this long are dropped; shared tabs stay.
      .filter((n) => !n.owner || now - n.updatedAt < STALE_MS);
  }

  list(): Note[] {
    return this.notes;
  }

  get(id: string): Note | undefined {
    return this.notes.find((n) => n.id === id);
  }

  inScope(owner: string | undefined): Note[] {
    return this.notes.filter((n) => n.owner === owner);
  }

  add(owner: string | undefined, title: string, text = '', language?: string): Note {
    const taken = this.inScope(owner).map((n) => n.title);
    let name = title.trim() || 'Note';
    for (let i = 2; taken.some((t) => sameTitle(t, name)); i++) name = `${title.trim() || 'Note'} ${i}`;
    const note: Note = { id: crypto.randomBytes(6).toString('hex'), title: name, text, language, owner, updatedAt: Date.now() };
    this.notes.push(note);
    this.save();
    return note;
  }

  /** Replaces or appends to the tab with this title in the scope, creating it if there is none. */
  write(owner: string | undefined, title: string, text: string, append: boolean, language?: string): Note {
    const existing = this.inScope(owner).find((n) => sameTitle(n.title, title));
    if (!existing) return this.add(owner, title, text, language);
    const joined = append && existing.text ? `${existing.text.replace(/\n*$/, '')}\n\n${text}` : text;
    return this.edit(existing.id, { text: joined, language: language ?? existing.language })!;
  }

  edit(id: string, patch: Partial<Pick<Note, 'title' | 'text' | 'language' | 'owner'>>): Note | undefined {
    const note = this.get(id);
    if (!note) return undefined;
    Object.assign(note, patch, { updatedAt: Date.now() });
    this.save();
    return note;
  }

  remove(id: string): void {
    this.notes = this.notes.filter((n) => n.id !== id);
    this.save();
  }

  /** A session's key changed (its id arrived, or /clear started a new one); its tabs go with it. */
  rekey(from: string, to: string): boolean {
    let moved = false;
    for (const n of this.notes) {
      if (n.owner === from) {
        n.owner = to;
        moved = true;
      }
    }
    if (moved) this.save();
    return moved;
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.notes, null, 2));
    } catch {
      // Costs only the edits since the last save.
    }
  }

  private save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }
}
