import { useRef, useState } from 'react';
import { TurnDetail } from './Elapsed';
import { StatusGlyph } from './StatusGlyph';
import { baseName, label, needsYou, statusText, type Prefs, type TermMeta } from './types';

type Drag = { kind: 'term'; id: string; project: string; parent?: string } | { kind: 'group'; project: string };
type Drop = { key: string; after: boolean } | null;

type Props = {
  terms: TermMeta[];
  activeId: string | null;
  renamingId: string | null;
  collapsed: Record<string, boolean>;
  onToggle: (path: string) => void;
  onNew: (projectPath: string) => void;
  onClose: (id: string) => void;
  onSelect: (id: string) => void;
  onRename: (id: string | null, name?: string) => void;
  onMoveTerm: (id: string, targetId: string, after: boolean) => void;
  onMoveGroup: (project: string, targetProject: string, after: boolean) => void;
  onAdd: () => void;
  onPrefs: () => void;
  onOverseer: (projectPath: string) => void;
  onCloseProject: (projectPath: string) => void;
  projects: string[];
  prefs: Prefs | null;
  background: Record<string, string>;
  newer: { version: string; url: string } | null;
};

const rowState = (t: TermMeta) =>
  t.queued && t.status !== 'working'
    ? t.queued.blocked
      ? 'blocked'
      : 'queued'
    : t.status === 'waiting' && !needsYou(t)
      ? 'done'
      : t.status;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function Sidebar(props: Props): JSX.Element {
  const { terms, activeId, renamingId, collapsed } = props;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copiedTimer = useRef<number>(0);

  const copySessionName = (t: TermMeta) => {
    if (!t.sessionId) return;
    window.clod.copySessionName(t.sessionId);
    setCopiedId(t.id);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopiedId(null), 1400);
  };

  const parentOf = (t: TermMeta) => (t.parentId ? terms.find((p) => p.id === t.parentId && p.role === 'overseer') : undefined);
  const childrenOf = (overseer: TermMeta) => terms.filter((t) => t.parentId === overseer.id);

  const groups = [...props.projects];
  for (const t of terms) if (!groups.some((g) => same(g, t.projectPath))) groups.push(t.projectPath);

  const overHalf = (e: React.DragEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY > box.top + box.height / 2;
  };

  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">clod</span>
      </div>

      <div className="sidebar-scroll" onDragEnd={endDrag}>
        {groups.map((project) => {
          const open = !collapsed[project];
          const local = terms.filter((t) => same(t.projectPath, project));
          const groupKey = `g:${project}`;
          const waiting = local.filter(needsYou).length;
          const top = local.filter((t) => !parentOf(t));

          return (
            <section className="group" key={project}>
              <header
                className={`group-head${drop?.key === groupKey ? (drop.after ? ' drop-after' : ' drop-before') : ''}`}
                onClick={() => props.onToggle(project)}
                title={project}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  setDrag({ kind: 'group', project });
                }}
                onDragOver={(e) => {
                  if (drag?.kind !== 'group' || same(drag.project, project)) return;
                  e.preventDefault();
                  setDrop({ key: groupKey, after: overHalf(e) });
                }}
                onDrop={(e) => {
                  if (drag?.kind === 'group' && drop) props.onMoveGroup(drag.project, project, drop.after);
                  e.preventDefault();
                  endDrag();
                }}
              >
                <svg className={`chevron${open ? ' open' : ''}`} viewBox="0 0 12 12" width="10" height="10">
                  <path d="M4 2.5L8 6l-4 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" />
                </svg>
                <span className="group-name">{baseName(project)}</span>
                {!open && waiting > 0 && <span className="status status-waiting" title={`${waiting} need you`} />}
                <span className="group-count">{local.length}</span>
                <button
                  className="group-add"
                  title="Overseer for this project: tracks and directs its other sessions"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onOverseer(project);
                  }}
                >
                  <svg viewBox="0 0 14 14" width="12" height="12">
                    <path d="M1.5 7s2-4 5.5-4 5.5 4 5.5 4-2 4-5.5 4-5.5-4-5.5-4z" fill="none" stroke="currentColor" strokeWidth="1.3" />
                    <circle cx="7" cy="7" r="1.7" fill="currentColor" />
                  </svg>
                </button>
                <button
                  className="group-add"
                  title="New session in this project"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onNew(project);
                  }}
                >
                  <svg viewBox="0 0 12 12" width="11" height="11">
                    <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.4" fill="none" />
                  </svg>
                </button>
                <button
                  className="group-add"
                  title="Close project"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onCloseProject(project);
                  }}
                >
                  <svg viewBox="0 0 12 12" width="10" height="10">
                    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.4" fill="none" />
                  </svg>
                </button>
              </header>

              {open && (
                <div className="group-body">
                  {top.map((t) => {
                    const children = childrenOf(t);
                    if (t.role !== 'overseer' || !children.length) return renderRow(t, project);
                    const key = `overseer:${project}`;
                    const unfolded = !collapsed[key] || children.some((c) => c.id === activeId);
                    const childWaiting = children.filter(needsYou).length;
                    const lead = (
                      <button
                        className={`row-fold${unfolded ? ' open' : ''}`}
                        title={unfolded ? 'Hide the sessions it started' : 'Show the sessions it started'}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onToggle(key);
                        }}
                      >
                        <svg className={`chevron${unfolded ? ' open' : ''}`} viewBox="0 0 12 12" width="10" height="10">
                          <path d="M4 2.5L8 6l-4 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" />
                        </svg>
                      </button>
                    );
                    const tail = (
                      <span
                        className="row-count"
                        title={`${children.length} ${children.length === 1 ? 'session' : 'sessions'} started by the overseer`}
                      >
                        {!unfolded && childWaiting > 0 && <span className="status status-waiting" title={`${childWaiting} need you`} />}
                        {children.length}
                      </span>
                    );
                    return (
                      <div key={t.id} className="folder">
                        {renderRow(t, project, { lead, tail })}
                        {unfolded && <div className="folder-body">{children.map((c) => renderRow(c, project))}</div>}
                      </div>
                    );
                  })}
                  {local.length === 0 && <div className="row-empty">No sessions</div>}
                </div>
              )}
            </section>
          );
        })}

        {groups.length === 0 && (
          <div className="sidebar-empty">
            No sessions open. Add a project, or right-click a folder in Explorer and choose Open with Clod.
          </div>
        )}
      </div>

      <div className="sidebar-foot">
        <div className="foot-row">
          <button className="add-project" onClick={props.onAdd}>
            <svg viewBox="0 0 12 12" width="11" height="11">
              <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.4" fill="none" />
            </svg>
            Add project
          </button>
          <button className="prefs-button" onClick={props.onPrefs} title="Preferences">
            <svg viewBox="0 0 16 16" width="14" height="14">
              <path
                d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6.9 1.5h2.2l.4 1.8 1.3.6 1.6-1 1.5 1.5-1 1.6.6 1.3 1.8.4v2.2l-1.8.4-.6 1.3 1 1.6-1.5 1.5-1.6-1-1.3.6-.4 1.8H6.9l-.4-1.8-1.3-.6-1.6 1-1.5-1.5 1-1.6-.6-1.3-1.8-.4V6.9l1.8-.4.6-1.3-1-1.6 1.5-1.5 1.6 1 1.3-.6z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
        {props.newer && (
          <a className="update-note" href={props.newer.url} target="_blank" rel="noreferrer" title="Open the changelog">
            Clod {props.newer.version} is available
          </a>
        )}
        <div className="hints">ctrl+pgup/pgdn switch · ctrl+t new · ctrl+w close · f2 rename</div>
      </div>
    </aside>
  );

  function renderRow(t: TermMeta, project: string, folder?: { lead: JSX.Element; tail: JSX.Element }): JSX.Element {
    const dropClass = drop?.key === t.id ? (drop.after ? ' drop-after' : ' drop-before') : '';
    const parent = parentOf(t)?.id;
    const state = props.background[t.id] && !needsYou(t) ? 'background' : rowState(t);
    // The selected row is the one you are typing into, so its own unsent text needs no reminder.
    const unsent = t.unsent && t.id !== activeId;
    return (
      <div
        key={t.id}
        className={`row status-row-${state}${t.id === activeId ? ' selected' : ''}${folder ? ' folder-row' : ''}${parent ? ' child' : ''}${t.favourite && props.prefs?.keepStarred !== false ? ' kept' : ''}${drag?.kind === 'term' && drag.id === t.id ? ' dragging' : ''}${dropClass}`}
        onClick={() => props.onSelect(t.id)}
        onMouseDown={(e) => {
          // Stops Chromium's middle-click autoscroll.
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          props.onClose(t.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          copySessionName(t);
        }}
        draggable={renamingId !== t.id}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          setDrag({ kind: 'term', id: t.id, project, parent });
        }}
        onDragOver={(e) => {
          // Reordering stays among siblings: top level, or the sessions under one overseer.
          if (drag?.kind !== 'term' || drag.id === t.id || !same(drag.project, project) || drag.parent !== parent) return;
          e.preventDefault();
          setDrop({ key: t.id, after: overHalf(e) });
        }}
        onDrop={(e) => {
          if (drag?.kind === 'term' && drop) props.onMoveTerm(drag.id, t.id, drop.after);
          e.preventDefault();
          endDrag();
        }}
      >
        {folder?.lead}
        <StatusGlyph term={t} background={props.background[t.id]} />
        <div className="row-main">
          {renamingId === t.id ? (
            <RenameField initial={label(t)} onDone={(name) => props.onRename(null, name)} onCancel={() => props.onRename(null)} />
          ) : (
            <div
              className="row-title"
              title={`${label(t)}
Double-click or F2 to rename. Right-click to copy the session name.`}
              onDoubleClick={(e) => {
                e.stopPropagation();
                props.onRename(t.id);
              }}
            >
              {label(t)}
            </div>
          )}
          <div className="row-meta">
            {copiedId === t.id ? (
              'Session name copied'
            ) : (
              <>
                {statusText(t, terms, props.background[t.id])}
                <TurnDetail term={t} prefs={props.prefs} />
              </>
            )}
          </div>
        </div>
        {(t.favourite || unsent) && (
          <span className="row-marks">
            {unsent && (
              <span className="row-mark" title="Unsent prompt">
                <PencilIcon />
              </span>
            )}
            {t.favourite && (
              <span className="row-mark row-mark-star" title="Favourite">
                <StarIcon filled />
              </span>
            )}
          </span>
        )}
        {folder?.tail}
        <button
          className={`row-star${t.favourite ? ' on' : ''}`}
          title={t.favourite ? 'Remove from favourites' : 'Favourite: star this session to find it again'}
          onClick={(e) => {
            e.stopPropagation();
            window.clod.setFavourite(t.id, !t.favourite);
          }}
        >
          <StarIcon filled={t.favourite} />
        </button>
        <button
          className="row-close"
          title="Close session (Ctrl+W, or middle-click the row)"
          onClick={(e) => {
            e.stopPropagation();
            props.onClose(t.id);
          }}
        >
          <svg viewBox="0 0 12 12" width="10" height="10">
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" fill="none" />
          </svg>
        </button>
      </div>
    );
  }
}

const STAR = 'M6 1.2l1.45 3.05 3.3.42-2.43 2.3.62 3.28L6 8.67l-2.94 1.58.62-3.28-2.43-2.3 3.3-.42z';

function StarIcon({ filled }: { filled?: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11">
      <path d={STAR} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  );
}

function PencilIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11">
      <path d="M2 10l.5-2.4L8 2.1l1.9 1.9-5.5 5.5zM6.9 3.2l1.9 1.9" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  );
}

export function RenameField({
  initial,
  onDone,
  onCancel,
  className = 'rename'
}: {
  initial: string;
  onDone: (name: string) => void;
  onCancel: () => void;
  className?: string;
}): JSX.Element {
  // Unmounting a focused input can fire blur after Enter or Escape already finished.
  const settled = useRef(false);
  const finish = (fn: () => void) => {
    if (settled.current) return;
    settled.current = true;
    fn();
  };
  return (
    <input
      className={className}
      defaultValue={initial}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        const value = e.currentTarget.value;
        if (e.key === 'Enter') finish(() => onDone(value));
        else if (e.key === 'Escape') finish(onCancel);
      }}
      onBlur={(e) => {
        const value = e.currentTarget.value;
        finish(() => onDone(value));
      }}
    />
  );
}
