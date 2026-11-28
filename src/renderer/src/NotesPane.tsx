import { useEffect, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { NoteEditor } from './NoteEditor';
import { RenameField } from './Sidebar';
import { label, noteOwner, type Note, type TermMeta } from './types';

const api = window.clod;
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const MIN_WIDTH = 260;

type Scope = 'session' | 'shared';

type Props = {
  notes: Note[];
  term: TermMeta | null;
  /** A note to show, set when the active session writes one; nonce re-applies the same note. */
  focus: { id: string; nonce: number } | null;
  onEdit: (id: string, patch: Partial<Pick<Note, 'title' | 'text'>>) => void;
};

function storedWidth(): number {
  const w = Number(localStorage.getItem('clod:notesWidth'));
  return w >= MIN_WIDTH ? w : 420;
}

export function NotesPane({ notes, term, focus, onEdit }: Props): JSX.Element {
  const owner = term ? noteOwner(term) : undefined;
  const [scope, setScope] = useState<Scope>(() => (localStorage.getItem('clod:notesScope') === 'session' ? 'session' : 'shared'));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState(storedWidth);
  const viewRef = useRef<EditorView | null>(null);

  const shown: Scope = scope === 'session' && owner ? 'session' : 'shared';
  const scopeKey = shown === 'session' ? owner! : '';
  const visible = notes.filter((n) => (shown === 'session' ? n.owner === owner : !n.owner));
  const current = visible.find((n) => n.id === picked[scopeKey]) ?? visible[0] ?? null;
  const sessionCount = owner ? notes.filter((n) => n.owner === owner).length : 0;
  const sharedCount = notes.filter((n) => !n.owner).length;

  useEffect(() => localStorage.setItem('clod:notesScope', scope), [scope]);
  useEffect(() => localStorage.setItem('clod:notesWidth', String(width)), [width]);

  useEffect(() => {
    const note = focus && notes.find((n) => n.id === focus.id);
    if (!note) return;
    setScope(note.owner ? 'session' : 'shared');
    setPicked((p) => ({ ...p, [note.owner ?? '']: note.id }));
  }, [focus]);

  const select = (id: string) => setPicked((p) => ({ ...p, [scopeKey]: id }));

  const add = async () => {
    const note = await api.addNote(shown === 'session' ? owner : undefined, 'Note');
    setPicked((p) => ({ ...p, [note.owner ?? '']: note.id }));
    requestAnimationFrame(() => viewRef.current?.focus());
  };

  const copyAll = () => {
    if (!current) return;
    api.writeClipboard(current.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const pasteIntoPrompt = () => {
    if (!current || !term) return;
    const sel = viewRef.current?.state.selection.main;
    const text = sel && !sel.empty ? viewRef.current!.state.sliceDoc(sel.from, sel.to) : current.text;
    api.input(term.id, PASTE_START + text + PASTE_END);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.term-slot.active textarea')?.focus());
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const max = () => Math.max(MIN_WIDTH, window.innerWidth * 0.6);
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.min(max(), Math.max(MIN_WIDTH, startW + startX - ev.clientX))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const closed = !term || term.status === 'ended' || term.status === 'exited';

  return (
    <aside className="notes" style={{ width }}>
      <div className="notes-resize" onPointerDown={startResize} title="Drag to resize" />
      <div className="notes-head">
        <div className="segmented" role="tablist">
          <button role="tab" aria-selected={shown === 'shared'} className={shown === 'shared' ? 'on' : ''} title="Tabs every session sees, kept until you delete them" onClick={() => setScope('shared')}>
            Shared{sharedCount ? <span className="seg-count">{sharedCount}</span> : null}
          </button>
          <button
            role="tab"
            aria-selected={shown === 'session'}
            className={shown === 'session' ? 'on' : ''}
            disabled={!owner}
            title={term ? `Tabs for ${label(term)} only. They follow it through /clear and restarts.` : 'Open a session for its own tabs'}
            onClick={() => setScope('session')}
          >
            This session{sessionCount ? <span className="seg-count">{sessionCount}</span> : null}
          </button>
        </div>
      </div>
      <div className="notes-tabs">
        {visible.map((n) =>
          renaming === n.id ? (
            <RenameField
              key={n.id}
              className="rename notes-rename"
              initial={n.title}
              onDone={(title) => {
                if (title.trim()) onEdit(n.id, { title: title.trim() });
                setRenaming(null);
              }}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <button
              key={n.id}
              className={`notes-tab${n.id === current?.id ? ' on' : ''}`}
              title="Double-click to rename, middle-click to delete, right-click for more"
              onClick={() => select(n.id)}
              // Stops the middle button starting autoscroll.
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && api.deleteNote(n.id)}
              onDoubleClick={() => setRenaming(n.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                select(n.id);
                api.noteMenu(n.id, owner ?? '');
              }}
            >
              {n.title}
            </button>
          )
        )}
        <button className="notes-add" title={shown === 'session' ? 'New tab for this session' : 'New shared tab'} onClick={() => void add()}>
          <svg viewBox="0 0 12 12" width="11" height="11">
            <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      </div>
      {current ? (
        <>
          <NoteEditor note={current} viewRef={viewRef} onChange={(text) => onEdit(current.id, { text })} />
          <div className="notes-foot">
            <button className="notes-button notes-primary" disabled={!current.text} onClick={copyAll}>
              {copied ? 'Copied' : 'Copy all'}
            </button>
            <button
              className="notes-button"
              disabled={closed || !current.text}
              title="Type the selection, or the whole tab, into this session's prompt without sending it"
              onClick={pasteIntoPrompt}
            >
              Paste into prompt
            </button>
            <button className="notes-more" title="Move or delete this tab" onClick={() => api.noteMenu(current.id, owner ?? '')}>
              <svg viewBox="0 0 12 12" width="12" height="12">
                <circle cx="2.5" cy="6" r="1.1" fill="currentColor" />
                <circle cx="6" cy="6" r="1.1" fill="currentColor" />
                <circle cx="9.5" cy="6" r="1.1" fill="currentColor" />
              </svg>
            </button>
          </div>
        </>
      ) : (
        <div className="notes-empty">
          <p>{shown === 'session' ? 'No tabs for this session.' : 'No shared tabs.'}</p>
          <p className="empty-dim">Click + to add one, or ask Claude to put text in your notes.</p>
        </div>
      )}
    </aside>
  );
}
