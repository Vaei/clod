/** starting: shell up, Claude not reported yet. waiting: Claude finished or asked something and needs you. */
export type Status = 'starting' | 'idle' | 'working' | 'waiting' | 'ended' | 'exited';

export type TermMeta = {
  id: string;
  projectPath: string;
  sessionId?: string;
  startedAt: number;
  status: Status;
  title?: string;
  name?: string;
  error?: boolean;
  /** Waiting on a permission prompt or question rather than a finished turn. */
  asking?: boolean;
  /** When the current or last turn started, and its output tokens so far. */
  turnStartedAt?: number;
  turnTokens?: number;
  queued?: Queued;
  /** A prompt taken out of the queue, kept to queue again later. */
  draft?: string;
  /** Claude decides instead of asking, writing "Decision:" lines for you to review. */
  unattended?: boolean;
  /** Decisions to show you: set when unattended is turned off or the session finishes. */
  report?: string[];
  role?: 'overseer';
  /** The overseer that started this session; the sidebar nests it there. */
  parentId?: string;
  /** It was working when Clod closed, so the task stopped part way. */
  interrupted?: boolean;
  /** Why a shell command is held back by build or perf coordination. */
  gate?: string;
  /** Starred by you, to find it again among many sessions. */
  favourite?: boolean;
  /** Text typed in the prompt box, or a prompt kept from the queue, that has not been sent. */
  unsent?: boolean;
};

/** Values of Claude's --permission-mode. bypassPermissions is --dangerously-skip-permissions. */
export type PermissionMode = 'manual' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'plan';

export type SoundEvent = 'question' | 'finished' | 'stopped';

export type Prefs = {
  /** Unset until the first-run prompt is answered. */
  permissionMode?: PermissionMode;
  showElapsed: boolean;
  /** Repeat the sound for a waiting session until you look at it. */
  reminder: { enabled: boolean; intervalSec: number };
  flashScreen: boolean;
  /** Stops Claude's "How is Claude doing?" survey from appearing. */
  hideFeedbackSurvey: boolean;
  /** Selecting text in a terminal copies it. */
  copyOnSelect: boolean;
  /** Copied terminal text has Claude's line wrapping and padding removed. */
  tidyCopy: boolean;
  /** Clicking a web link in a terminal asks before opening it. */
  confirmLinks: boolean;
  /** Shift+Enter after a numbered or bulleted line starts the next item. */
  continueLists: boolean;
  /** The prompt whose reply is in view stays pinned at the top of the terminal. */
  pinPrompt: boolean;
  /** Claude prints into the terminal's scrollback instead of its fullscreen view, so find and prompt jumps reach all of it. */
  classicTui: boolean;
  /** Starred sessions refuse to close until unstarred. */
  keepStarred: boolean;
  /** Runs Claude and Clod above normal priority so typing keeps up while builds load the CPU. */
  boostPriority: boolean;
  /** Look on GitHub for a newer tagged version. */
  checkUpdates: boolean;
  /** Unreal build and perf coordination between sessions. */
  coordination: {
    enabled: boolean;
    insights: boolean;
    gameRuns: boolean;
    editorBlocksBuilds: boolean;
    agentLocks: boolean;
    /** Close Unreal processes that stay not responding, or -Cmd runs with no CPU activity. */
    closeHung: boolean;
  };
  showTokens: boolean;
  volume: number;
  outputDevice: string;
  sounds: Record<SoundEvent, { enabled: boolean; sound: string }>;
};

/** A prompt held until another session finishes a turn. ready: that turn ended, sent once this session is free. */
export type Queued = { afterId: string; prompt: string; ready: boolean; blocked?: string };

export type MenuAction = 'copy' | 'paste' | 'selectAll' | 'clearInput' | 'copyId' | 'rename' | 'queue' | 'unattended' | 'favourite' | 'close';

export type ClipboardContent = { text: string; image: boolean; files: string[] };

export type OpenOptions = { projectPath: string; sessionId?: string };

/** A tab in the notes pane. owner is the session key it belongs to; unset means shared by every session. */
export type Note = { id: string; title: string; text: string; language?: string; owner?: string; updatedAt: number };

/** reveal: a session wrote this note, so its pane may open on it. */
export type NotesChange = { notes: Note[]; reveal?: { noteId: string; termId: string } };

/** The key session notes are stored under: Claude's session id once known, so they follow /clear and a restart. */
export const noteOwner = (t: Pick<TermMeta, 'id' | 'sessionId'>): string => t.sessionId ?? t.id;

export type ConfirmRequest = {
  title: string;
  detail?: string;
  /** Label of the confirming button. */
  confirm: string;
  danger?: boolean;
};

export type ClodApi = {
  listTerminals: () => Promise<TermMeta[]>;
  openTerminal: (opts: OpenOptions) => Promise<TermMeta>;
  /** Resumes the most recently closed session; null when none is left to reopen. */
  reopenClosed: () => Promise<TermMeta | null>;
  pickProject: () => Promise<TermMeta | null>;
  takeLaunch: () => Promise<TermMeta[]>;
  input: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => void;
  ack: (id: string, bytes: number) => void;
  close: (id: string) => void;
  rename: (id: string, name: string) => void;
  reorder: (ids: string[]) => void;
  queuePrompt: (id: string, afterId: string, prompt: string) => Promise<string | null>;
  unqueue: (id: string) => void;
  /** What each session left running after its turn, keyed by terminal id. */
  setBackground: (running: Record<string, string>) => void;
  discardDraft: (id: string) => void;
  /** What is typed but unsent in Claude's prompt box. */
  setTyped: (id: string, text: string) => void;
  setUnattended: (id: string, on: boolean) => void;
  setFavourite: (id: string, on: boolean) => void;
  openOverseer: (projectPath: string) => Promise<TermMeta>;
  dismissReport: (id: string) => void;
  markSeen: (id: string) => void;
  /** Project folders in sidebar order; they stay until closed, with or without sessions. */
  getProjects: () => Promise<string[]>;
  setProjects: (paths: string[]) => void;
  getPrefs: () => Promise<Prefs>;
  version: () => Promise<string>;
  /** A newer version than this build, if one has been found. */
  newerVersion: () => Promise<{ version: string; url: string } | null>;
  onNewerVersion: (cb: (p: { version: string; url: string }) => void) => () => void;
  setPrefs: (prefs: Prefs) => Promise<void>;
  readClipboard: () => Promise<ClipboardContent>;
  /** Shows the terminal's right-click menu, with path actions when linkPath names the file link under the mouse; the chosen action comes back through onMenuAction. */
  terminalMenu: (id: string, hasSelection: boolean, linkPath: string | null) => void;
  onMenuAction: (cb: (p: { id: string; action: MenuAction }) => void) => () => void;
  writeClipboard: (text: string) => void;
  /** Copies the name other sessions message it by, or the session ID while Claude has not named it. */
  copySessionName: (sessionId: string) => void;
  /** Each path resolved for the session, or null where nothing exists. */
  resolvePaths: (termId: string, paths: string[]) => Promise<(string | null)[]>;
  openPath: (fullPath: string) => void;
  getNotes: () => Promise<Note[]>;
  /** Creates a tab; owner unset makes it shared. */
  addNote: (owner: string | undefined, title: string) => Promise<Note>;
  /** Saves typed edits; not echoed back through onNotes. */
  editNote: (id: string, patch: Partial<Pick<Note, 'title' | 'text'>>) => void;
  /** Move, delete and the other rare tab actions, as a native menu. */
  noteMenu: (id: string, owner: string) => void;
  /** Deletes a tab, confirming first when it has text. */
  deleteNote: (id: string) => void;
  onNotes: (cb: (change: NotesChange) => void) => () => void;
  /** A question from the main process, shown in Clod's own dialog and answered through answerConfirm. */
  onConfirm: (cb: (req: ConfirmRequest & { id: number }) => void) => () => void;
  answerConfirm: (id: number, ok: boolean) => void;
  onData: (cb: (p: { id: string; data: string }) => void) => () => void;
  onUpdate: (cb: (term: TermMeta) => void) => () => void;
  onOpened: (cb: (term: TermMeta) => void) => () => void;
};
