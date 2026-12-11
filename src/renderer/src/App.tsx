import { useCallback, useEffect, useRef, useState } from 'react';
import { RenameField, Sidebar } from './Sidebar';
import { TurnDetail } from './Elapsed';
import { FirstRun, PrefsPanel } from './PrefsPanel';
import { DecisionReport } from './DecisionReport';
import { useConfirm } from './ConfirmDialog';
import { QueuePanel } from './QueuePanel';
import { NotesPane } from './NotesPane';
import { useAttention } from './attention';
import { soundFor } from './sounds';
import { useSessionHistory } from './sessionHistory';
import { StatusGlyph } from './StatusGlyph';
import { screenBackground, TerminalStage } from './TerminalStage';
import { label, needsYou, statusText, type Note, type Prefs, type TermMeta } from './types';

const api = window.clod;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Keeps each project's sessions together, so list order, sidebar order and Ctrl+PgUp/PgDn agree. */
function insertGrouped(list: TermMeta[], term: TermMeta): TermMeta[] {
  let last = -1;
  list.forEach((t, i) => {
    if (same(t.projectPath, term.projectPath)) last = i;
  });
  if (last < 0) return [...list, term];
  return [...list.slice(0, last + 1), term, ...list.slice(last + 1)];
}

export function App(): JSX.Element {
  const [terms, setTerms] = useState<TermMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Where the rename field opens: the sidebar row or the title bar, never both.
  const [renaming, setRenaming] = useState<{ id: string; where: 'side' | 'title' } | null>(null);
  const renamingId = renaming?.id ?? null;
  const [queueOpen, setQueueOpen] = useState(false);
  const [projects, setProjects] = useState<string[] | null>(null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  // Sessions whose turn ended with work still running in the background, from Claude's status line.
  const [background, setBackground] = useState<Record<string, string>>({});
  const [newer, setNewer] = useState<{ version: string; url: string } | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesOpen, setNotesOpen] = useState(() => localStorage.getItem('clod:notesOpen') === '1');
  // A background session wrote a note the pane did not open for.
  const [notesFresh, setNotesFresh] = useState(false);
  const [noteFocus, setNoteFocus] = useState<{ id: string; nonce: number } | null>(null);
  const activeIdRef = useRef<string | null>(null);

  useEffect(() => {
    void api.getNotes().then(setNotes);
    return api.onNotes(({ notes: list, reveal }) => {
      setNotes(list);
      if (!reveal) return;
      if (reveal.termId && reveal.termId !== activeIdRef.current) {
        setNotesFresh(true);
        return;
      }
      setNotesOpen(true);
      setNoteFocus({ id: reveal.noteId, nonce: Date.now() });
    });
  }, []);

  useEffect(() => {
    localStorage.setItem('clod:notesOpen', notesOpen ? '1' : '0');
    if (notesOpen) setNotesFresh(false);
  }, [notesOpen]);

  const editNote = useCallback((id: string, patch: Partial<Pick<Note, 'title' | 'text'>>) => {
    setNotes((list) => list.map((n) => (n.id === id ? { ...n, ...patch } : n)));
    api.editNote(id, patch);
  }, []);

  const notesOpenRef = useRef(notesOpen);
  notesOpenRef.current = notesOpen;
  const toggleNotes = useCallback(() => {
    const open = !notesOpenRef.current;
    setNotesOpen(open);
    const target = open ? '.notes .cm-content' : '.term-slot.active textarea';
    requestAnimationFrame(() => document.querySelector<HTMLElement>(target)?.focus());
  }, []);

  useEffect(() => {
    void api.newerVersion().then(setNewer);
    return api.onNewerVersion(setNewer);
  }, []);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('clod:collapsed') ?? '{}');
    } catch {
      return {};
    }
  });

  const termsRef = useRef(terms);
  termsRef.current = terms;
  activeIdRef.current = activeId;

  const adopt = useCallback((term: TermMeta) => {
    setTerms((prev) => insertGrouped(prev, term));
    // An overseer starting a session should not pull you away from what you are looking at.
    if (!term.parentId) setActiveId(term.id);
  }, []);

  const commitOrder = useCallback((next: TermMeta[]) => {
    setTerms(next);
    api.reorder(next.map((t) => t.id));
  }, []);

  const sessionExists = useCallback((id: string) => termsRef.current.some((t) => t.id === id), []);
  useSessionHistory(activeId, setActiveId, sessionExists);

  const attention = useAttention(terms, activeId, prefs);
  const { ask, dialog: confirmDialog } = useConfirm();
  const attentionRef = useRef(attention.onEvent);
  attentionRef.current = attention.onEvent;

  const launch = useCallback(() => {
    void api.takeLaunch().then((list) => {
      // Restored and launched terminals arrive in saved order; group them the same way new ones are.
      const grouped = list.reduce<TermMeta[]>(insertGrouped, []);
      setTerms(grouped);
      api.reorder(grouped.map((t) => t.id));
      if (list.length) setActiveId(list[list.length - 1].id);
    });
  }, []);

  useEffect(() => {
    const offUpdate = api.onUpdate((term) => {
      const prev = termsRef.current.find((t) => t.id === term.id);
      const event = prev && soundFor(prev, term);
      if (event) attentionRef.current(term, event);
      setTerms((list) => list.map((t) => (t.id === term.id ? term : t)));
    });
    const offOpened = api.onOpened(adopt);
    // Sessions wait for the first-run permission choice, since it decides how they start.
    void api.getPrefs().then((p) => {
      setPrefs(p);
      if (p.permissionMode) launch();
    });
    return () => {
      offUpdate();
      offOpened();
    };
  }, [adopt, launch]);

  useEffect(() => {
    localStorage.setItem('clod:collapsed', JSON.stringify(collapsed));
  }, [collapsed]);

  useEffect(() => {
    void api.getProjects().then(setProjects);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const next: Record<string, string> = {};
      for (const t of termsRef.current) {
        const running = t.status !== 'working' ? screenBackground(t.id) : undefined;
        if (running) next[t.id] = running;
      }
      setBackground((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
        api.setBackground(next);
        return next;
      });
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  const saveProjects = useCallback((next: string[]) => {
    setProjects(next);
    api.setProjects(next);
  }, []);

  // A session in a folder the sidebar has not seen adds that folder as a project.
  useEffect(() => {
    if (!projects) return;
    const missing = terms.map((t) => t.projectPath).filter((p, i, all) => !projects.some((q) => same(q, p)) && all.findIndex((q) => same(q, p)) === i);
    if (missing.length) saveProjects([...projects, ...missing]);
  }, [terms, projects, saveProjects]);

  useEffect(() => {
    const term = terms.find((t) => t.id === activeId);
    document.title = term ? `${label(term)} - Clod` : 'Clod';
  }, [terms, activeId]);

  const openNew = useCallback(
    async (projectPath?: string) => {
      const term = projectPath ? await api.openTerminal({ projectPath }) : await api.pickProject();
      if (term) {
        adopt(term);
        api.reorder(insertGrouped(termsRef.current, term).map((t) => t.id));
      }
    },
    [adopt]
  );

  const reopenClosed = useCallback(async () => {
    const term = await api.reopenClosed();
    if (!term) return;
    adopt(term);
    setActiveId(term.id);
    api.reorder(insertGrouped(termsRef.current, term).map((t) => t.id));
  }, [adopt]);

  const close = useCallback((id: string) => {
    api.close(id);
    setTerms((prev) => {
      const index = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      setActiveId((current) => {
        if (current !== id) return current;
        const neighbour = next[Math.min(index, next.length - 1)];
        return neighbour ? neighbour.id : null;
      });
      return next;
    });
  }, []);

  const kept = useCallback((t: TermMeta) => Boolean(t.favourite) && prefsRef.current?.keepStarred !== false, []);

  const confirmClose = useCallback(
    async (id: string) => {
      const term = termsRef.current.find((t) => t.id === id);
      if (term && kept(term)) {
        const unstar = await ask({ title: `Unstar ${label(term)} to close it`, detail: 'Starred sessions stay open.', confirm: 'Unstar' });
        if (unstar) api.setFavourite(id, false);
        return;
      }
      if (term?.status === 'working') {
        const ok = await ask({ title: `Close ${label(term)}?`, detail: 'It is still working.', confirm: 'Close', danger: true });
        if (!ok) return;
      }
      close(id);
    },
    [ask, close, kept]
  );

  const openLink = useCallback(
    async (url: string) => {
      if (prefsRef.current?.confirmLinks !== false) {
        const ok = await ask({
          title: 'Open this link in your browser?',
          detail: url,
          confirm: 'Open',
          onDontAsk: () => {
            if (!prefsRef.current) return;
            const next = { ...prefsRef.current, confirmLinks: false };
            setPrefs(next);
            void api.setPrefs(next);
          }
        });
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.term-slot.active textarea')?.focus());
        if (!ok) return;
      }
      window.open(url);
    },
    [ask]
  );

  const cycle = useCallback((delta: number) => {
    const list = termsRef.current;
    if (list.length < 2) return;
    setActiveId((current) => {
      const index = list.findIndex((t) => t.id === current);
      return list[(index + delta + list.length) % list.length].id;
    });
  }, []);

  const rename = useCallback(
    (id: string | null, name?: string) => {
      if (id) {
        setRenaming({ id, where: 'side' });
        return;
      }
      const target = renamingId;
      setRenaming(null);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.term-slot.active textarea')?.focus());
      if (target && name !== undefined) {
        const term = termsRef.current.find((t) => t.id === target);
        // Saving the automatic title unchanged would pin it and stop it following the session.
        if (term && name.trim() !== label(term)) api.rename(target, name);
      }
    },
    [renamingId]
  );

  const moveTerm = useCallback(
    (id: string, targetId: string, after: boolean) => {
      const list = termsRef.current;
      const moving = list.find((t) => t.id === id);
      if (!moving) return;
      const rest = list.filter((t) => t.id !== id);
      const at = rest.findIndex((t) => t.id === targetId);
      if (at < 0) return;
      commitOrder([...rest.slice(0, at + (after ? 1 : 0)), moving, ...rest.slice(at + (after ? 1 : 0))]);
    },
    [commitOrder]
  );

  const moveGroup = useCallback(
    (project: string, target: string, after: boolean) => {
      const list = projectsRef.current ?? [];
      const rest = list.filter((p) => !same(p, project));
      const at = rest.findIndex((p) => same(p, target));
      if (at < 0) return;
      const order = [...rest.slice(0, at + (after ? 1 : 0)), project, ...rest.slice(at + (after ? 1 : 0))];
      saveProjects(order);
      // Sessions follow their projects, so Ctrl+PgUp/PgDn walks the sidebar top to bottom.
      const rank = (t: TermMeta) => order.findIndex((p) => same(p, t.projectPath));
      commitOrder([...termsRef.current].sort((a, b) => rank(a) - rank(b)));
    },
    [commitOrder, saveProjects]
  );

  const closeProject = useCallback(
    async (project: string) => {
      const local = termsRef.current.filter((t) => same(t.projectPath, project));
      const sessions = local.filter((t) => !kept(t));
      const starred = local.length - sessions.length;
      const busy = sessions.filter((t) => t.status === 'working').length;
      if (!sessions.length && starred) {
        await ask({ title: 'Unstar its sessions to close this project', detail: 'Starred sessions stay open.', confirm: 'OK' });
        return;
      }
      if (sessions.length) {
        const notes = [
          busy ? `${busy} ${busy === 1 ? 'is' : 'are'} still working.` : '',
          starred ? `${starred} starred ${starred === 1 ? 'session stays' : 'sessions stay'} open.` : ''
        ].filter(Boolean);
        const ok = await ask({
          title: `Close ${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'} in this project?`,
          detail: notes.join(' ') || undefined,
          confirm: 'Close',
          danger: busy > 0
        });
        if (!ok) return;
        for (const t of sessions) close(t.id);
      }
      if (!starred) saveProjects((projectsRef.current ?? []).filter((p) => !same(p, project)));
    },
    [ask, close, kept, saveProjects]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        e.stopPropagation();
        toggleNotes();
        return;
      }
      // Text fields keep their own keys; Ctrl+W there should not close a session.
      const field = (e.target as HTMLElement).closest?.('input, textarea, select, .cm-editor');
      if (field && !field.classList.contains('xterm-helper-textarea')) return;
      if (e.key === 'F2' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (!activeId) return;
        e.preventDefault();
        e.stopPropagation();
        setRenaming({ id: activeId, where: 'title' });
        return;
      }
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        e.stopPropagation();
        void reopenClosed();
        return;
      }
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'pagedown' || key === 'pageup') {
        e.preventDefault();
        e.stopPropagation();
        cycle(key === 'pagedown' ? 1 : -1);
      } else if (key === 't') {
        e.preventDefault();
        e.stopPropagation();
        const term = termsRef.current.find((t) => t.id === activeId);
        void openNew(term?.projectPath);
      } else if (key === 'w') {
        if (!activeId) return;
        e.preventDefault();
        e.stopPropagation();
        void confirmClose(activeId);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeId, confirmClose, cycle, openNew, reopenClosed, toggleNotes]);

  const active = terms.find((t) => t.id === activeId) ?? null;

  // The terminal's right-click menu: session actions here, text actions in TerminalStage.
  useEffect(() => {
    return api.onMenuAction(({ id, action }) => {
      const term = termsRef.current.find((t) => t.id === id);
      if (!term) return;
      if (action === 'copyId' && term.sessionId) api.copySessionName(term.sessionId);
      else if (action === 'rename') setRenaming({ id, where: 'title' });
      else if (action === 'queue') setQueueOpen(true);
      else if (action === 'unattended') api.setUnattended(id, !term.unattended);
      else if (action === 'favourite') api.setFavourite(id, !term.favourite);
      else if (action === 'close') void confirmClose(id);
    });
  }, [confirmClose]);

  useEffect(() => setQueueOpen(false), [activeId]);

  return (
    <div className="app">
      <Sidebar
        terms={terms}
        activeId={activeId}
        renamingId={renaming?.where === 'side' ? renamingId : null}
        collapsed={collapsed}
        onToggle={(path) => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }))}
        onNew={(path) => void openNew(path)}
        onClose={(id) => void confirmClose(id)}
        onSelect={setActiveId}
        onRename={rename}
        onMoveTerm={moveTerm}
        onMoveGroup={moveGroup}
        onCloseProject={(p) => void closeProject(p)}
        projects={projects ?? []}
        onAdd={() => void openNew()}
        onPrefs={() => setPrefsOpen(true)}
        onOverseer={(project) =>
          void api.openOverseer(project).then((term) => {
            if (!termsRef.current.some((t) => t.id === term.id)) {
              // First in its project's group, above the sessions it watches.
              const list = termsRef.current;
              const at = list.findIndex((t) => t.projectPath.toLowerCase() === term.projectPath.toLowerCase());
              const next = at < 0 ? [...list, term] : [...list.slice(0, at), term, ...list.slice(at)];
              commitOrder(next);
            }
            setActiveId(term.id);
          })
        }
        prefs={prefs}
        background={background}
        newer={prefs?.checkUpdates === false ? null : newer}
      />
      <main className="main">
        <header className="titlebar">
          {active && (
            <>
              <StatusGlyph term={active} background={background[active.id]} />
              {renaming?.where === 'title' && renamingId === active.id ? (
                <RenameField
                  className="rename rename-title"
                  initial={label(active)}
                  onDone={(name) => rename(null, name)}
                  onCancel={() => rename(null)}
                />
              ) : (
                <span
                  className="titlebar-name"
                  title="Double-click or F2 to rename"
                  onDoubleClick={() => setRenaming({ id: active.id, where: 'title' })}
                >
                  {label(active)}
                </span>
              )}
              <span className={`titlebar-status status-text-${active.status === 'waiting' && !needsYou(active) ? 'done' : active.status}`}>{statusText(active, terms, background[active.id])}
                <TurnDetail term={active} prefs={prefs} />
              </span>
              <span className="titlebar-path">{active.projectPath}</span>
              <button
                className={`titlebar-button${active.unattended ? ' on unattended' : ''}`}
                title="Claude decides instead of asking you, and lists its decisions when you switch this off or it finishes"
                onClick={() => api.setUnattended(active.id, !active.unattended)}
              >
                <svg viewBox="0 0 12 12" width="11" height="11">
                  <path d="M6 1.5v2M6 8.5v2M1.5 6h2M8.5 6h2" stroke="currentColor" strokeWidth="1.4" />
                  <circle cx="6" cy="6" r="1.6" fill="currentColor" />
                </svg>
                {active.unattended ? 'Unattended on' : 'Unattended'}
              </button>
              <button
                className={`titlebar-button${active.queued || queueOpen ? ' on' : ''}`}
                title="Send a prompt to this session when another one finishes its turn"
                onClick={() => setQueueOpen((v) => !v)}
              >
                <svg viewBox="0 0 12 12" width="11" height="11">
                  <path d="M2 3h8M2 6h8M2 9h5" stroke="currentColor" strokeWidth="1.4" fill="none" />
                </svg>
                {active.queued ? 'Queued' : 'Queue prompt'}
                {!active.queued && active.draft && <span className="titlebar-dot" title="A prompt is kept, ready to queue again" />}
              </button>
            </>
          )}
          <button
            className={`titlebar-button${notesOpen ? ' on' : ''}`}
            title="Notes: text to copy, and prompts for later (Ctrl+Shift+N)"
            onClick={toggleNotes}
          >
            <svg viewBox="0 0 12 12" width="11" height="11">
              <path d="M2.5 1.5h5l2 2v7h-7zM4.5 6h3M4.5 8.5h3" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
            </svg>
            Notes
            {notesFresh && <span className="titlebar-dot" />}
          </button>
        </header>
        <div className="workspace">
          <div className="workspace-term">
            {active && queueOpen && (
              <QueuePanel
                key={active.id}
                term={active}
                terms={terms}
                onClose={() => {
                  setQueueOpen(false);
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('.term-slot.active textarea')?.focus());
                }}
              />
            )}
            <TerminalStage terms={terms} activeId={activeId} copyOnSelect={prefs?.copyOnSelect !== false}
              listContinuation={prefs?.continueLists !== false}
              tidy={prefs?.tidyCopy !== false}
              pinPrompt={prefs?.pinPrompt !== false}
              onOpenLink={openLink}
            />
            {terms.length === 0 && (
              <div className="empty">
                <div className="empty-mark">://</div>
                <p>No sessions open.</p>
                <p className="empty-dim">Add a project on the left. Use /resume inside Claude to pick up an earlier session.</p>
              </div>
            )}
          </div>
          {notesOpen && <NotesPane notes={notes} term={active} focus={noteFocus} onEdit={editNote} />}
        </div>
      </main>
      {attention.overlay}
      {confirmDialog}
      {active?.report && <DecisionReport term={active} onClose={() => api.dismissReport(active.id)} />}
      {prefs && !prefs.permissionMode && (
        <FirstRun
          onDone={(mode) => {
            const next = { ...prefs, permissionMode: mode };
            setPrefs(next);
            void api.setPrefs(next).then(launch);
          }}
        />
      )}
      {prefs && prefsOpen && (
        <PrefsPanel
          prefs={prefs}
          onChange={(next) => {
            setPrefs(next);
            void api.setPrefs(next);
          }}
          onClose={() => setPrefsOpen(false)}
        />
      )}
    </div>
  );
}
