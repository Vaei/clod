import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Gate } from './gate';
import { boostClaude, boostSelf } from './priority';
import { handleMcp } from './mcp';
import { NotesStore } from './notes';
import { PtyManager, type HookPayload, type SavedSession } from './ptys';
import { OVERSEER_PROMPT, SESSION_PROMPT, toolsFor, type NotesAccess } from './tools';
import { UnrealWatch } from './unreal';
import { CHANGELOG_URL, watchForUpdates } from './update';
import { currentVersion } from './version';
import { noteOwner, type ClipboardContent, type ConfirmRequest, type MenuAction, type Prefs, type TermMeta } from '../shared/types';

let win: BrowserWindow | null = null;
let ptys: PtyManager;
let gate: Gate;
let watch: UnrealWatch;
let notes: NotesAccess;
const mcpToken = crypto.randomBytes(16).toString('hex');
let serverPort = 0;
let rendererReady = false;
let restored = false;
let quitting = false;
let quitConfirmed = false;
const SHOW_FALLBACK_MS = 3000;
const PTY_WORKER_STOP_MS = 1500;
const launchQueue: string[] = [];

const dataFile = (name: string) => path.join(app.getPath('userData'), name);

function readJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(dataFile(name), 'utf8')) as T;
  } catch {
    return fallback;
  }
}

const confirmWaiting = new Map<number, (ok: boolean) => void>();
let confirmSeq = 0;

/** Asks in Clod's own dialog, or a native one while the renderer cannot answer. */
function confirm(req: ConfirmRequest): Promise<boolean> {
  if (!win) return Promise.resolve(false);
  if (!rendererReady) {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: [req.confirm, 'Cancel'], defaultId: 1, cancelId: 1, message: req.title, detail: req.detail });
    return Promise.resolve(choice === 0);
  }
  const id = ++confirmSeq;
  win.webContents.send('confirm:ask', { ...req, id });
  return new Promise((resolve) => confirmWaiting.set(id, resolve));
}

function writeJson(name: string, value: unknown): void {
  try {
    fs.writeFileSync(dataFile(name), JSON.stringify(value, null, 2));
  } catch {
    // Only costs restoring tabs or names next launch.
  }
}

const names: Record<string, string> = {};
const favourites = new Set<string>();

const saveFavourites = () => writeJson('favourites.json', [...favourites]);

const DEFAULT_PREFS: Prefs = {
  showElapsed: true,
  reminder: { enabled: true, intervalSec: 60 },
  flashScreen: true,
  hideFeedbackSurvey: true,
  copyOnSelect: true,
  tidyCopy: true,
  confirmLinks: true,
  continueLists: true,
  pinPrompt: true,
  classicTui: true,
  keepStarred: true,
  boostPriority: true,
  checkUpdates: true,
  coordination: { enabled: true, insights: true, gameRuns: true, editorBlocksBuilds: true, agentLocks: true, closeHung: true },
  showTokens: true,
  volume: 0.7,
  outputDevice: 'default',
  sounds: {
    question: { enabled: true, sound: 'knock' },
    finished: { enabled: true, sound: 'chime' },
    stopped: { enabled: true, sound: 'descend' }
  }
};
let prefs: Prefs = DEFAULT_PREFS;

function loadPrefs(): Prefs {
  const saved = readJson<Partial<Prefs>>('prefs.json', {});
  return {
    ...DEFAULT_PREFS,
    ...saved,
    sounds: { ...DEFAULT_PREFS.sounds, ...saved.sounds },
    coordination: { ...DEFAULT_PREFS.coordination, ...saved.coordination }
  };
}

/** Sessions open at quit come back on the next launch, with any prompt typed or held but not sent. */
function saveOpen(): void {
  // Before the saved sessions are reopened, the live list is empty and would overwrite them.
  if (!quitting && restored) writeJson('open.json', ptys.resumable(fs.existsSync));
}

function readOpen(): SavedSession[] {
  const list = readJson<unknown>('open.json', []);
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => e && typeof e.projectPath === 'string')
    .map((e) => ({
      ...e,
      sessionId: typeof e.sessionId === 'string' ? e.sessionId : undefined,
      draft: typeof e.draft === 'string' ? e.draft : undefined,
      typed: typeof e.typed === 'string' ? e.typed : undefined,
      parentSession: typeof e.parentSession === 'string' ? e.parentSession : undefined
    }));
}

/** Folders passed on the command line, as Explorer's "Open with Clod" does. */
function foldersIn(argv: string[]): string[] {
  const args = argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-'));
  return args
    .map((a) => path.resolve(a.replace(/"/g, '')))
    .filter((dir) => {
      try {
        return fs.statSync(dir).isDirectory();
      } catch {
        return false;
      }
    });
}

/** Bash and PowerShell calls pass the build and perf gate; it may hold the hook open until the command can run. */
async function gatedPreToolUse(id: string, p: HookPayload & { tool_input?: { command?: string }; tool_use_id?: string }, res: http.ServerResponse) {
  let closed = false;
  res.on('close', () => (closed = true));
  watch.noteLaunch(id, String(p.tool_input?.command ?? ''));
  const reason = await gate.acquire(
    id,
    ptys.list().find((t) => t.id === id)?.projectPath ?? '',
    p.tool_use_id,
    String(p.tool_input?.command ?? ''),
    (why) => ptys.setGate(id, why ? `Waiting: ${why}` : null),
    () => closed
  );
  if (closed) return null;
  if (!reason) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/**
 * One local server for both channels, tagged with the terminal id: Claude's hooks post their payload to /hook,
 * and the MCP tools live at /mcp behind a per-launch token.
 */
function startServer(): Promise<number> {
  const server = http.createServer((req, res) => {
    const hook = /^\/hook\/(t\d+)$/.exec(req.url ?? '');
    const mcp = /^\/mcp\/(t\d+)$/.exec(req.url ?? '');
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      if (mcp) {
        if (req.headers.authorization !== `Bearer ${mcpToken}`) return void res.writeHead(401).end();
        if (req.method !== 'POST') return void res.writeHead(405).end();
        handleMcp(req, res, body, toolsFor(mcp[1], ptys, gate, watch, prefs.coordination.agentLocks, openAndShow, notes));
        return;
      }
      let reply: unknown = null;
      if (hook) {
        try {
          const payload = JSON.parse(body) as HookPayload & { tool_use_id?: string };
          const tool = payload.tool_name ?? '';
          if (payload.hook_event_name === 'PreToolUse' && (tool === 'Bash' || tool === 'PowerShell')) {
            reply = await gatedPreToolUse(hook[1], payload, res);
          } else {
            if (payload.hook_event_name === 'PostToolUse') gate.finished(hook[1], payload.tool_use_id);
            reply = ptys.hook(hook[1], payload);
          }
        } catch {
          // Malformed payload, nothing to apply.
        }
      }
      if (!res.writableEnded) res.end(reply ? JSON.stringify(reply) : '');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
}

function writeHookSettings(): string {
  const post = (seconds: number) =>
    `[ -n "$CLOD_PORT" ] && curl -s -m ${seconds} -X POST -H "Content-Type: application/json" ` +
    '--data-binary @- "http://127.0.0.1:$CLOD_PORT/hook/$CLOD_TERM" 2>/dev/null; exit 0';
  const hook = { type: 'command', command: post(2), shell: 'bash', timeout: 5 };
  // Held open while a build or perf run waits its turn.
  const gateHook = { type: 'command', command: post(3600), shell: 'bash', timeout: 3600, statusMessage: 'Clod: checking Unreal build and perf locks' };
  const events = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'];
  const hooks: Record<string, unknown> = Object.fromEntries(events.map((e) => [e, [{ hooks: [hook] }]]));
  hooks.PreToolUse = [
    { matcher: 'AskUserQuestion', hooks: [hook] },
    { matcher: 'Bash|PowerShell', hooks: [gateHook] }
  ];
  writeJson('claude-hooks.json', prefs.classicTui ? { hooks, tui: 'default' } : { hooks });
  return dataFile('claude-hooks.json');
}

function writeMcpConfig(termId: string): string {
  fs.mkdirSync(dataFile('mcp'), { recursive: true });
  const name = path.join('mcp', `${termId}.json`);
  writeJson(name, {
    mcpServers: {
      clod: { type: 'http', url: `http://127.0.0.1:${serverPort}/mcp/${termId}`, headers: { Authorization: `Bearer ${mcpToken}` } }
    }
  });
  return dataFile(name);
}

function openAndShow(dir: string, parentId?: string): TermMeta {
  const term = ptys.open(dir, undefined, undefined, parentId);
  if (win && rendererReady) win.webContents.send('terminal:opened', term);
  return term;
}

/** Files copied in Explorer arrive as a path list, not text. */
function clipboardFiles(): string[] {
  if (!clipboard.has('FileNameW')) return [];
  const raw = clipboard.readBuffer('FileNameW').toString('utf16le');
  return raw.split(String.fromCharCode(0)).filter(Boolean);
}

/** The name other Claude sessions message this one by, from Claude's own registry of running sessions. */
function sessionName(sessionId: string): string | undefined {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'sessions');
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return undefined;
  }
  for (const file of files) {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { sessionId?: string; name?: string };
      if (entry.sessionId === sessionId && entry.name) return entry.name;
    } catch {
      // A session mid-write; the others still count.
    }
  }
  return undefined;
}

function readClipboard(): ClipboardContent {
  const text = clipboard.readText();
  return { text, image: !text && !clipboard.readImage().isEmpty(), files: text ? [] : clipboardFiles() };
}

function applyPriority(p: Prefs): void {
  if (!p.boostPriority) return;
  boostSelf(app.getAppMetrics().map((m) => m.pid));
  void boostClaude(ptys.shellPids());
}

/** The star follows the session row through /clear, so it moves to whichever session id the row now has. */
function storeFavourite(term: TermMeta, prev: TermMeta): void {
  if (prev.sessionId) favourites.delete(prev.sessionId);
  if (term.favourite && term.sessionId) favourites.add(term.sessionId);
  else if (term.sessionId) favourites.delete(term.sessionId);
  saveFavourites();
}

function onTermChange(term: TermMeta, prev: TermMeta): void {
  if (term.favourite !== prev.favourite || (term.favourite && term.sessionId !== prev.sessionId)) storeFavourite(term, prev);
  if (noteOwner(term) !== noteOwner(prev) && notes.store.rekey(noteOwner(prev), noteOwner(term))) notes.changed();
  // A permission prompt pauses before the command runs, so only a turn that really ended lets go of its locks.
  if (prev.status === 'working' && term.status !== 'working' && !term.asking) gate.releaseToolHolds(term.id);
  const heldPrompt = (t: TermMeta) => t.queued?.prompt ?? t.draft;
  if (term.sessionId !== prev.sessionId || term.status !== prev.status || heldPrompt(term) !== heldPrompt(prev)) saveOpen();
  if (term.status === 'waiting' && prev.status !== 'waiting' && win && !win.isFocused()) win.flashFrame(true);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 820,
    minHeight: 520,
    show: false,
    backgroundColor: '#141519',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#17181c', symbolColor: '#9aa0aa', height: 38 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  win.once('ready-to-show', () => win?.show());
  // ready-to-show waits for a first paint, which a busy or wedged GPU can hold back indefinitely.
  setTimeout(() => {
    if (win && !win.isVisible()) win.show();
  }, SHOW_FALLBACK_MS);
  win.on('close', (e) => {
    if (!win || quitConfirmed) return;
    const busy = ptys.list().filter((t) => t.status === 'working').length;
    if (!busy) return;
    e.preventDefault();
    void confirm({
      title: `${busy} ${busy === 1 ? 'session is' : 'sessions are'} still working`,
      detail: 'Quitting stops them mid-task. They reopen next launch, but the interrupted task does not continue on its own.',
      confirm: 'Quit anyway',
      danger: true
    }).then((ok) => {
      if (!ok) return;
      quitConfirmed = true;
      win?.close();
    });
  });
  win.on('focus', () => win?.flashFrame(false));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-start-loading', () => {
    rendererReady = false;
    for (const resolve of confirmWaiting.values()) resolve(false);
    confirmWaiting.clear();
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));

  win.on('closed', () => {
    win = null;
    rendererReady = false;
  });
}

/** Resolves each path against the session's folders, then matches a partial one to a file the session touched. */
function resolvePaths(termId: string, paths: string[]): Promise<(string | null)[]> {
  const context = ptys.pathContext(termId);
  if (!context) return Promise.resolve(paths.map(() => null));
  return Promise.all(
    paths.map(async (p) => {
      const expanded = p.replace(/^~(?=[\\/])/, os.homedir());
      for (const base of context.bases) {
        const full = path.resolve(base, expanded);
        if (await exists(full)) return full;
      }
      return path.isAbsolute(expanded) ? null : touchedMatch(context.touched, expanded);
    })
  );
}

function exists(full: string): Promise<boolean> {
  return fs.promises.access(full).then(
    () => true,
    () => false
  );
}

function touchedMatch(touched: string[], partial: string): string | null {
  const tail = path.sep + path.normalize(partial).toLowerCase();
  for (let i = touched.length - 1; i >= 0; i--) {
    if (touched[i].toLowerCase().endsWith(tail)) return touched[i];
  }
  return null;
}

const RUNNABLE = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|lnk|url|reg|hta|cpl|jar|py|pyw)$/i;

/** Opens with the file's default app; anything Windows would run instead is shown in Explorer. */
function openPath(fullPath: string): void {
  if (RUNNABLE.test(fullPath)) {
    shell.showItemInFolder(fullPath);
    return;
  }
  void fs.promises.stat(fullPath).then(
    (stat) => (stat.isDirectory() ? openFolder(fullPath) : void shell.openPath(fullPath)),
    () => undefined
  );
}

/** Electron opens folders with the "explore" verb, which always means Explorer; this uses the default verb, so a replacement file manager gets it. */
function openFolder(fullPath: string): void {
  spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${fullPath}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true
  }).unref();
}

// Errors before the window exists would otherwise leave a windowless process with no trace.
process.on('uncaughtException', (err) => logError(err));
process.on('unhandledRejection', (err) => logError(err));

function logError(err: unknown): void {
  try {
    fs.appendFileSync(dataFile('clod.log'), `${new Date().toISOString()} ${err instanceof Error ? err.stack : String(err)}\n`);
  } catch {
    // Nowhere left to report it.
  }
}

// A separate profile, so a test or dev copy does not hand its arguments to the running Clod.
if (process.env.CLOD_USER_DATA) app.setPath('userData', process.env.CLOD_USER_DATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  launchQueue.push(...foldersIn(process.argv));
  app.on('second-instance', (_event, argv) => {
    const dirs = foldersIn(argv);
    if (win && rendererReady) {
      for (const dir of dirs) win.webContents.send('terminal:opened', ptys.open(dir));
    } else {
      launchQueue.push(...dirs);
    }
    if (win) {
      if (!win.isVisible()) win.show();
      if (win.isMinimized()) win.restore();
      win.focus();
    } else if (app.isReady()) {
      createWindow();
    }
  });
  app.whenReady().then(start);
}

async function start(): Promise<void> {
  app.setAppUserModelId('com.clod.app');
  // The default menu's Ctrl+R reload and zoom keys would fire over the terminal.
  Menu.setApplicationMenu(null);
  Object.assign(names, readJson<Record<string, string>>('names.json', {}));
  const starred = readJson<unknown>('favourites.json', []);
  if (Array.isArray(starred)) for (const s of starred) if (typeof s === 'string') favourites.add(s);
  prefs = loadPrefs();

  const store = new NotesStore(dataFile('notes.json'));
  notes = {
    store,
    changed: (reveal) => win?.webContents.send('notes:changed', { notes: store.list(), reveal })
  };

  serverPort = await startServer();
  fs.writeFileSync(dataFile('session-prompt.md'), SESSION_PROMPT);
  fs.writeFileSync(dataFile('overseer-prompt.md'), `${SESSION_PROMPT}

${OVERSEER_PROMPT}`);
  ptys = new PtyManager({
    webContents: () => win?.webContents ?? null,
    settingsFile: writeHookSettings(),
    hookPort: serverPort,
    mcpConfig: writeMcpConfig,
    overseerPrompt: dataFile('overseer-prompt.md'),
    sessionPrompt: dataFile('session-prompt.md'),
    onClose: (id) => gate.release(id),
    onClaudeStarted: (shellPid) => {
      if (prefs.boostPriority) void boostClaude([shellPid]);
    },
    names: () => names,
    favourites: () => favourites,
    permissionMode: () => prefs.permissionMode ?? 'manual',
    extraEnv: (): Record<string, string> => (prefs.hideFeedbackSurvey ? { CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' } : {}),
    onChange: onTermChange
  });

  gate = new Gate(
    () => prefs.coordination,
    (id) => {
      const t = ptys.list().find((x) => x.id === id);
      return t ? t.name || t.title || 'a session' : 'a closed session';
    },
    (dir) =>
      ptys.list().some((t) => {
        if (t.status === 'ended' || t.status === 'exited') return false;
        const p = t.projectPath.toLowerCase();
        return p.startsWith(dir) || dir.startsWith(p);
      })
  );

  watch = new UnrealWatch(
    (id) => {
      const t = ptys.list().find((x) => x.id === id && x.status !== 'exited' && x.status !== 'ended');
      return t ? t.name || t.title || 'a session' : null;
    },
    () => prefs.coordination.enabled && prefs.coordination.closeHung,
    (p) => logError(`Closed hung ${p.name} ${p.pid} (${p.why ?? 'on request'})`)
  );

  ipcMain.handle('terminals:list', () => ptys.list());
  ipcMain.handle('overseer:open', (_event, projectPath: string) => {
    const dir = path.resolve(projectPath);
    const existing = ptys
      .list()
      .find((t) => t.role === 'overseer' && t.status !== 'exited' && t.projectPath.toLowerCase() === dir.toLowerCase());
    if (existing) return existing;
    const term = ptys.open(dir, undefined, 'overseer');
    saveOpen();
    return term;
  });

  ipcMain.handle('terminals:open', (_event, opts: { projectPath: string; sessionId?: string }) => {
    return ptys.open(opts.projectPath, opts.sessionId);
  });

  ipcMain.handle('terminals:reopen-closed', () => {
    const term = ptys.reopenClosed();
    if (term) saveOpen();
    return term ?? null;
  });

  ipcMain.handle('project:pick', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: 'Add project',
      properties: ['openDirectory']
    });
    if (result.canceled || !result.filePaths.length) return null;
    return ptys.open(result.filePaths[0]);
  });

  ipcMain.handle('launch:take', () => {
    if (!restored) {
      ptys.reopenAll(readOpen().filter((e) => fs.existsSync(e.projectPath)));
    }
    rendererReady = true;
    restored = true;
    for (const dir of launchQueue.splice(0)) ptys.open(dir);
    // Everything running, so a reloaded window picks its terminals back up.
    return ptys.list();
  });

  ipcMain.on('terminals:input', (_event, { id, data }: { id: string; data: string }) => ptys.write(id, data));
  ipcMain.on('terminals:resize', (_event, { id, cols, rows }: { id: string; cols: number; rows: number }) =>
    ptys.resize(id, cols, rows)
  );
  ipcMain.on('terminals:ack', (_event, { id, bytes }: { id: string; bytes: number }) => ptys.ack(id, bytes));
  ipcMain.on('terminals:close', (_event, { id }: { id: string }) => {
    ptys.close(id);
    saveOpen();
  });
  ipcMain.on('terminals:rename', (_event, { id, name }: { id: string; name: string }) => {
    const term = ptys.list().find((t) => t.id === id);
    const clean = name.trim();
    if (term?.sessionId) {
      if (clean) names[term.sessionId] = clean;
      else delete names[term.sessionId];
      writeJson('names.json', names);
    }
    ptys.rename(id, clean);
  });
  ipcMain.on('terminals:reorder', (_event, ids: string[]) => {
    ptys.reorder(ids);
    saveOpen();
  });

  ipcMain.handle('terminals:queue', (_event, { id, afterId, prompt }: { id: string; afterId: string; prompt: string }) =>
    ptys.queuePrompt(id, afterId, prompt)
  );
  ipcMain.on('terminals:unqueue', (_event, { id }: { id: string }) => ptys.unqueue(id));
  ipcMain.on('terminals:background', (_event, running: Record<string, string>) => ptys.setBackground(running));
  ipcMain.on('terminals:discard-draft', (_event, { id }: { id: string }) => ptys.discardDraft(id));
  ipcMain.on('terminals:typed', (_event, { id, text }: { id: string; text: string }) => {
    if (ptys.setTyped(id, text)) saveOpen();
  });
  ipcMain.on('terminals:unattended', (_event, { id, on }: { id: string; on: boolean }) => ptys.setUnattended(id, on));
  ipcMain.on('terminals:favourite', (_event, { id, on }: { id: string; on: boolean }) => ptys.setFavourite(id, on));
  ipcMain.on('terminals:seen', (_event, { id }: { id: string }) => ptys.markSeen(id));
  ipcMain.on('terminals:dismiss-report', (_event, { id }: { id: string }) => ptys.dismissReport(id));

  ipcMain.handle('projects:get', () => {
    const list = readJson<unknown>('projects.json', []);
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  });
  ipcMain.on('projects:set', (_event, paths: string[]) => writeJson('projects.json', paths));

  ipcMain.handle('app:version', () => currentVersion());
  let newer: { version: string; url: string } | null = null;
  ipcMain.handle('app:newer', () => (prefs.checkUpdates ? newer : null));
  watchForUpdates(
    () => prefs.checkUpdates,
    (version) => {
      newer = { version, url: CHANGELOG_URL };
      win?.webContents.send('app:newer', newer);
    }
  );
  ipcMain.handle('prefs:get', () => prefs);
  ipcMain.handle('prefs:set', (_event, next: Prefs) => {
    if (next.boostPriority && !prefs.boostPriority) applyPriority(next);
    const tuiChanged = next.classicTui !== prefs.classicTui;
    prefs = next;
    writeJson('prefs.json', prefs);
    if (tuiChanged) writeHookSettings();
  });

  ipcMain.on('terminal:menu', (event, { id, hasSelection, linkPath }: { id: string; hasSelection: boolean; linkPath: string | null }) => {
    const term = ptys.list().find((t) => t.id === id);
    if (!term || !win) return;
    const act = (action: MenuAction) => () => event.sender.send('terminal:menu-action', { id, action });
    Menu.buildFromTemplate([
      ...(linkPath
        ? [
            { label: 'Open', click: () => openPath(linkPath) },
            { label: 'Open containing folder', click: () => openFolder(path.dirname(linkPath)) },
            { label: 'Copy path', click: () => clipboard.writeText(linkPath) },
            { type: 'separator' as const }
          ]
        : []),
      { label: 'Copy', accelerator: 'Ctrl+C', enabled: hasSelection, click: act('copy') },
      { label: 'Paste', accelerator: 'Ctrl+V', click: act('paste') },
      { label: 'Select all', click: act('selectAll') },
      { label: 'Clear typed text', accelerator: 'Ctrl+Shift+Backspace', click: act('clearInput') },
      { type: 'separator' },
      { label: 'Copy session name', enabled: Boolean(term.sessionId), click: act('copyId') },
      { label: 'Rename', accelerator: 'F2', click: act('rename') },
      { label: 'Queue prompt...', click: act('queue') },
      { label: 'Unattended', type: 'checkbox', checked: Boolean(term.unattended), click: act('unattended') },
      { label: 'Favourite', type: 'checkbox', checked: Boolean(term.favourite), click: act('favourite') },
      ...(term.gate ? [{ label: 'Run held command now', click: () => gate.override(id) }] : []),
      { type: 'separator' },
      { label: 'Close session', accelerator: 'Ctrl+W', click: act('close') }
    ]).popup({ window: win });
  });

  ipcMain.handle('notes:get', () => store.list());
  ipcMain.handle('notes:add', (_event, { owner, title }: { owner?: string; title: string }) => {
    const note = store.add(owner, title);
    notes.changed();
    return note;
  });
  // Typed edits are not sent back: the editor already has them, and an echo could undo newer keystrokes.
  ipcMain.on('notes:edit', (_event, { id, patch }: { id: string; patch: { title?: string; text?: string } }) => {
    store.edit(id, { ...(patch.text !== undefined ? { text: patch.text } : {}), ...(patch.title?.trim() ? { title: patch.title.trim() } : {}) });
  });
  /** Deletes a notes tab, asking first when it has text. */
  const removeNote = async (id: string) => {
    const note = store.get(id);
    if (!note) return;
    if (note.text.trim() && !(await confirm({ title: `Delete "${note.title}"?`, detail: 'Its text cannot be recovered.', confirm: 'Delete', danger: true }))) return;
    if (!store.get(id)) return;
    store.remove(id);
    notes.changed();
  };
  ipcMain.on('confirm:answer', (_event, { id, ok }: { id: number; ok: boolean }) => {
    confirmWaiting.get(id)?.(ok);
    confirmWaiting.delete(id);
  });
  ipcMain.on('notes:delete', (_event, id: string) => void removeNote(id));
  ipcMain.on('notes:menu', (_event, { id, owner }: { id: string; owner: string }) => {
    const note = store.get(id);
    if (!note || !win) return;
    const remove = () => void removeNote(id);
    const move = (to: string | undefined) => () => {
      store.edit(id, { owner: to });
      notes.changed({ noteId: id, termId: '' });
    };
    Menu.buildFromTemplate([
      note.owner
        ? { label: 'Move to shared', click: move(undefined) }
        : { label: 'Move to this session', enabled: Boolean(owner), click: move(owner) },
      { type: 'separator' },
      { label: 'Delete tab', click: remove }
    ]).popup({ window: win });
  });

  ipcMain.handle('clipboard:read', readClipboard);
  ipcMain.on('clipboard:write', (_event, text: string) => clipboard.writeText(text));
  ipcMain.on('clipboard:session', (_event, sessionId: string) => clipboard.writeText(sessionName(sessionId) ?? sessionId));
  ipcMain.handle('paths:resolve', (_event, { termId, paths }: { termId: string; paths: string[] }) => resolvePaths(termId, paths));
  ipcMain.on('paths:open', (_event, fullPath: string) => openPath(fullPath));

  createWindow();
  // Renderer and GPU processes start with the window; boost once they exist.
  win?.webContents.once('did-finish-load', () => applyPriority(prefs));
}

app.on('before-quit', (e) => {
  if (quitting) return;
  saveOpen();
  notes?.store.flush();
  quitting = true;
  if (!ptys?.list().length) return;
  // node-pty stops each terminal's output worker a second after kill. Exiting before that deadlocks Node's
  // shutdown: it joins the worker while the worker waits for this thread to read its pipe.
  e.preventDefault();
  win?.hide();
  ptys.killAll();
  setTimeout(() => app.quit(), PTY_WORKER_STOP_MS);
});

app.on('window-all-closed', () => {
  app.quit();
});
