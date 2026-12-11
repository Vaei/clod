import type { WebContents } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as pty from 'node-pty';
import type { TermMeta } from '../shared/types';
import { decisionsSince, transcriptInfo, transcriptSize, TurnTokens } from './sessions';

const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const ESC = '\x1b';
const CTRL_C = '\x03';
const INTERRUPT_SETTLE_MS = 1500;
// Longer than the renderer's background poll, so a turn that leaves a shell running is seen before it counts as finished.
const FINISH_SETTLE_MS = 4000;

// Above the high water mark the pty is paused so the producer slows down instead of the UI freezing.
const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 512 * 1024;
const COALESCE_MS = 8;
const TITLE_POLL_MS = 2000;
const MAX_CLOSED = 20;

// Set when Clod itself runs inside a Claude session; a child Claude would treat itself as nested.
const INHERITED_CLAUDE_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SSE_PORT'];

// A TUI that dies without cleanup leaves mouse and focus reporting on, and the reports land at the shell prompt as text.
const RESET_INPUT_MODES = String.raw`printf '\e[?1000l\e[?1002l\e[?1003l\e[?1004l\e[?1005l\e[?1006l\e[?1015l'`;

export type SavedSession = {
  projectPath: string;
  /** Absent for a session that never ran a turn: it has no transcript to resume, so it starts new. */
  sessionId?: string;
  role?: 'overseer';
  /** The parent overseer's Claude session, since terminal ids change across restarts. */
  parentSession?: string;
  state?: { status: TermMeta['status']; asking: boolean; error: boolean };
  /** A queued prompt comes back as a draft: the session it waited on has a new id after a restart. */
  draft?: string;
  /** Unsent text in Claude's prompt box, typed back in once the session starts. */
  typed?: string;
};

export type HookPayload = {
  hook_event_name?: string;
  session_id?: string;
  transcript_path?: string;
  message?: string;
  notification_type?: string;
  stop_hook_active?: boolean;
  tool_name?: string;
  cwd?: string;
  tool_input?: { file_path?: unknown; notebook_path?: unknown };
};

const MAX_TOUCHED = 256;

/** What Clod prints back through the hook, read by Claude as hook output. */
export type HookReply = Record<string, unknown> | null;

const UNATTENDED_CONTEXT =
  'Unattended mode: the user is away and will not answer. Do not ask questions or wait for confirmation. ' +
  'Wherever you would ask, make the best decision yourself and keep going. For each such decision, write one line ' +
  'in your reply starting with "Decision:" saying what you chose and why. The user reviews these lines later.';

const UNATTENDED_CONTINUE =
  'Unattended mode: the user is away. If you stopped to ask something or are waiting on a choice, decide it yourself, ' +
  'write a "Decision:" line, and continue. If the work is complete, stop with a one-line summary.';

type Term = TermMeta & {
  proc: pty.IPty;
  wc: WebContents;
  queue: string[];
  timer: NodeJS.Timeout | null;
  unacked: number;
  paused: boolean;
  exited: boolean;
  bootCommand: string | null;
  transcriptPath?: string;
  asking: boolean;
  lastHookAt: number;
  tokens?: TurnTokens;
  /** State saved at the last quit, applied once Claude reports the reopened session. */
  restore?: SavedSession['state'];
  /** Transcript offset where the current unattended stretch began. */
  decisionsFrom?: number;
  reported?: boolean;
  /** A new session that has not run a turn yet: prompts queued after it wait for its first turn. */
  fresh: boolean;
  typed?: string;
  /** Text to type into the prompt box once Claude reports the session started. */
  retype?: string;
  /** Claude's working folder as its hooks last reported it. */
  cwd?: string;
  /** Absolute paths of files Claude's tools touched, most recent last, to resolve partial paths it prints. */
  touched: string[];
  /** What Claude left running after its turn ("1 shell"), as the renderer reads it off the screen. */
  background?: string;
  finishTimer?: NodeJS.Timeout;
};

type Options = {
  webContents: () => WebContents | null;
  settingsFile: string;
  hookPort: number;
  names: () => Record<string, string>;
  /** Session ids starred as favourites. */
  favourites: () => Set<string>;
  permissionMode: () => string;
  extraEnv: () => Record<string, string>;
  /** Writes the terminal's MCP config and returns its path. */
  mcpConfig: (termId: string) => string;
  overseerPrompt: string;
  sessionPrompt: string;
  onChange: (term: TermMeta, prev: TermMeta) => void;
  onClose: (termId: string) => void;
  onClaudeStarted: (shellPid: number) => void;
};

let counter = 0;

function meta(t: Term): TermMeta {
  const { id, projectPath, sessionId, startedAt, status, title, name, error, asking, turnStartedAt, turnTokens } = t;
  const { queued, draft, unattended, report, role, parentId, gate, interrupted, favourite } = t;
  const unsent = Boolean(t.typed || t.retype || (!queued && draft)) || undefined;
  return { id, projectPath, sessionId, startedAt, status, title, name, error, asking, turnStartedAt, turnTokens, queued, draft, unattended, report, role, parentId, gate, interrupted, favourite, unsent };
}

const label = (t: TermMeta) => t.name || t.title || 'New session';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const ENTER = '\r';
// Claude drops an Enter that lands in the same read as the paste.
const SUBMIT_DELAY_MS = 150;

export class PtyManager {
  private terms = new Map<string, Term>();
  /** Sessions closed since launch, newest last, for reopenClosed. */
  private closed: SavedSession[] = [];

  constructor(private opts: Options) {
    setInterval(() => this.pollTitles(), TITLE_POLL_MS);
  }

  list(): TermMeta[] {
    return [...this.terms.values()].map(meta);
  }

  /** Terminals worth reopening next launch: a transcript to resume, or a prompt typed or held but not sent. */
  resumable(exists: (file: string) => boolean): SavedSession[] {
    return [...this.terms.values()]
      .filter((t) => t.status !== 'ended' && t.status !== 'exited')
      .flatMap((t) => this.saved(t, exists) ?? []);
  }

  private saved(t: Term, exists: (file: string) => boolean): SavedSession | undefined {
    // A resumed session has no transcript path until its first hook, which can take seconds.
    const resumes = Boolean(t.sessionId && (t.transcriptPath ? exists(t.transcriptPath) : !t.fresh));
    const draft = t.queued?.prompt ?? t.draft;
    const typed = t.typed || t.retype;
    if (!resumes && !draft && !typed) return undefined;
    const state = { status: t.status, asking: t.asking, error: Boolean(t.error) };
    const parentSession = t.parentId ? this.terms.get(t.parentId)?.sessionId : undefined;
    return { projectPath: t.projectPath, sessionId: resumes ? t.sessionId : undefined, role: t.role, parentSession, state, draft, typed };
  }

  /** Brings back the most recently closed session, under its overseer if that is still open. */
  reopenClosed(): TermMeta | undefined {
    const saved = this.closed.pop();
    if (!saved) return undefined;
    const parentId = saved.parentSession
      ? [...this.terms.values()].find((t) => t.role === 'overseer' && t.sessionId === saved.parentSession)?.id
      : undefined;
    const term = this.terms.get(this.open(saved.projectPath, saved.sessionId, saved.role, parentId).id)!;
    term.draft = saved.draft;
    term.retype = saved.typed;
    return meta(term);
  }

  /** Brings back the sessions saved at the last quit, each under the overseer that started it. */
  reopenAll(list: SavedSession[]): void {
    const opened = list.map((saved) => {
      const term = this.terms.get(this.open(saved.projectPath, saved.sessionId, saved.role).id)!;
      term.restore = saved.state;
      term.draft = saved.draft;
      term.retype = saved.typed;
      return term;
    });
    list.forEach((saved, i) => {
      if (!saved.parentSession) return;
      opened[i].parentId = opened.find((t) => t.role === 'overseer' && t.sessionId === saved.parentSession)?.id;
    });
  }

  /** Returns whether the text changed. */
  setTyped(id: string, text: string): boolean {
    const term = this.terms.get(id);
    if (!term || term.typed === text) return false;
    // The box has text again since the restart, so the saved text was typed back or replaced.
    this.update(term, { typed: text, ...(text ? { retype: undefined } : {}) });
    return true;
  }

  open(dir: string, sessionId?: string, role?: 'overseer', parentId?: string): TermMeta {
    // One spelling per folder, so sessions group together whichever way the path arrived.
    const projectPath = path.resolve(dir);
    const wc = this.opts.webContents();
    if (!wc) throw new Error('no window');

    const id = `t${++counter}`;
    const command = [
      'claude',
      sessionId ? `--resume ${sessionId}` : '',
      `--permission-mode ${this.opts.permissionMode()}`,
      '--settings "$CLOD_SETTINGS"',
      '--mcp-config "$CLOD_MCP"',
      role === 'overseer' ? '--append-system-prompt-file "$CLOD_OVERSEER_PROMPT"' : '--append-system-prompt-file "$CLOD_SESSION_PROMPT"'
    ]
      .filter(Boolean)
      .join(' ');

    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CLOD: '1',
      PROMPT_COMMAND: process.env.PROMPT_COMMAND ? `${RESET_INPUT_MODES}; ${process.env.PROMPT_COMMAND}` : RESET_INPUT_MODES,
      CLOD_PORT: String(this.opts.hookPort),
      CLOD_TERM: id,
      CLOD_SETTINGS: this.opts.settingsFile.replace(/\\/g, '/'),
      CLOD_MCP: this.opts.mcpConfig(id).replace(/\\/g, '/'),
      CLOD_OVERSEER_PROMPT: this.opts.overseerPrompt.replace(/\\/g, '/'),
      CLOD_SESSION_PROMPT: this.opts.sessionPrompt.replace(/\\/g, '/'),
      ...this.opts.extraEnv()
    };
    for (const key of INHERITED_CLAUDE_VARS) delete env[key];

    const proc = pty.spawn(BASH, ['--login', '-i'], {
      name: 'xterm-256color',
      cols: 120,
      rows: 32,
      cwd: projectPath,
      env
    });

    const term: Term = {
      id,
      projectPath,
      sessionId,
      startedAt: Date.now(),
      status: 'starting',
      name: sessionId ? this.opts.names()[sessionId] : undefined,
      favourite: (sessionId && this.opts.favourites().has(sessionId)) || undefined,
      proc,
      wc,
      queue: [],
      timer: null,
      unacked: 0,
      paused: false,
      exited: false,
      bootCommand: command,
      asking: false,
      lastHookAt: 0,
      role,
      parentId,
      fresh: !sessionId,
      touched: []
    };
    this.terms.set(id, term);

    proc.onData((data) => {
      if (term.exited) return;
      if (term.bootCommand) {
        const cmd = term.bootCommand;
        term.bootCommand = null;
        setTimeout(() => {
          // Ctrl+U first: a key typed into the shell before now would otherwise prefix the command.
          if (!term.exited) proc.write('\x15' + cmd + '\r');
        }, 60);
      }
      term.queue.push(data);
      this.schedule(term);
    });

    proc.onExit(() => {
      this.flush(term);
      term.exited = true;
      this.update(term, { status: 'exited' });
    });

    return meta(term);
  }

  hook(id: string, p: HookPayload): HookReply {
    const term = this.terms.get(id);
    if (!term || term.exited) return null;
    term.lastHookAt = Date.now();

    const patch: Partial<Term> = {};
    if (p.session_id && p.session_id !== term.sessionId) {
      // /clear and /resume switch the session under the same Claude process.
      patch.sessionId = p.session_id;
      patch.name = this.opts.names()[p.session_id];
      if (this.opts.favourites().has(p.session_id)) patch.favourite = true;
      patch.title = undefined;
      patch.error = false;
    }
    if (p.transcript_path) patch.transcriptPath = p.transcript_path;
    if (p.cwd) term.cwd = p.cwd;
    this.recordTouched(term, p.tool_input?.file_path ?? p.tool_input?.notebook_path);

    switch (p.hook_event_name) {
      case 'SessionStart':
        patch.status = 'idle';
        patch.asking = false;
        // A reopened session shows what it was doing when Clod closed, not a blank idle.
        if (term.restore) {
          const was = term.restore;
          term.restore = undefined;
          if (was.status === 'working') {
            patch.status = 'waiting';
            patch.interrupted = true;
          } else if (was.status === 'waiting') {
            patch.status = 'waiting';
            patch.asking = was.asking;
          }
        }
        if (term.retype) term.proc.write(PASTE_START + term.retype + PASTE_END);
        // A new Claude process; it is running by now, so it can be found and boosted.
        this.opts.onClaudeStarted(term.proc.pid);
        break;
      case 'UserPromptSubmit':
        patch.status = 'working';
        patch.asking = false;
        patch.interrupted = false;
        patch.fresh = false;
        patch.turnStartedAt = Date.now();
        patch.turnTokens = 0;
        patch.tokens = new TurnTokens(p.transcript_path ?? term.transcriptPath ?? '');
        break;
      case 'PostToolUse':
        patch.status = 'working';
        patch.asking = false;
        break;
      case 'Notification':
        // The 60 s idle reminder is not a question.
        if (p.notification_type === 'idle_prompt' || /waiting for your input/i.test(p.message ?? '')) break;
        patch.status = 'waiting';
        patch.asking = true;
        break;
      case 'Stop':
        if (term.unattended && !p.stop_hook_active) {
          this.update(term, patch);
          return { decision: 'block', reason: UNATTENDED_CONTINUE };
        }
        patch.status = 'waiting';
        patch.asking = false;
        if (term.unattended) {
          patch.report = this.takeDecisions(term);
          term.reported = true;
        }
        break;
      case 'SessionEnd':
        patch.status = 'ended';
        patch.asking = false;
        break;
    }

    if (patch.transcriptPath || patch.sessionId) {
      const info = transcriptInfo(patch.transcriptPath ?? term.transcriptPath ?? '');
      if (info) {
        patch.title = info.title || undefined;
        patch.error = info.error;
      }
    }
    this.update(term, patch);

    if (!term.unattended) return null;
    if (p.hook_event_name === 'UserPromptSubmit') {
      return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: UNATTENDED_CONTEXT } };
    }
    if (p.hook_event_name === 'PreToolUse' && p.tool_name === 'AskUserQuestion') {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: UNATTENDED_CONTEXT
        }
      };
    }
    return null;
  }

  private recordTouched(term: Term, file: unknown): void {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return;
    const full = path.normalize(file);
    const at = term.touched.indexOf(full);
    if (at >= 0) term.touched.splice(at, 1);
    term.touched.push(full);
    if (term.touched.length > MAX_TOUCHED) term.touched.shift();
  }

  /** Where a path Claude printed in this session may live: its folders to resolve against and the files it touched. */
  pathContext(id: string): { bases: string[]; touched: string[] } | null {
    const term = this.terms.get(id);
    if (!term) return null;
    const bases = term.cwd && term.cwd !== term.projectPath ? [term.cwd, term.projectPath] : [term.projectPath];
    return { bases, touched: term.touched };
  }

  /** Turning it off hands back the decisions made so far; turning it on nudges a session that is waiting on you. */
  setUnattended(id: string, on: boolean): void {
    const term = this.terms.get(id);
    if (!term || Boolean(term.unattended) === on) return;
    if (on) {
      term.decisionsFrom = transcriptSize(term.transcriptPath);
      term.reported = false;
      this.update(term, { unattended: true, report: undefined });
      if (term.status === 'waiting') this.submit(term, 'I am away. Carry on, make the decisions yourself, and log each as a "Decision:" line.');
    } else {
      const decisions = this.takeDecisions(term);
      // Nothing new since the finish report: no second, empty one.
      this.update(term, { unattended: false, report: decisions.length || !term.reported ? decisions : undefined });
    }
  }

  setGate(id: string, why: string | null): void {
    const term = this.terms.get(id);
    if (term) this.update(term, { gate: why ?? undefined });
  }

  /** Sends a prompt now if the session is free; returns why not otherwise. */
  sendPrompt(id: string, prompt: string): string | null {
    const term = this.terms.get(id);
    if (!term || term.exited) return 'No such session.';
    if (term.status !== 'idle' && term.status !== 'waiting') return `${label(term)} is ${term.status}; queue the prompt instead.`;
    this.submit(term, prompt);
    return null;
  }

  /** A first prompt for a session that is still starting: sent once Claude reports it is ready. */
  queueWhenReady(id: string, prompt: string): void {
    const term = this.terms.get(id);
    if (term) this.update(term, { queued: { afterId: id, prompt, ready: true } });
  }

  shellPids(): number[] {
    return [...this.terms.values()].filter((t) => !t.exited).map((t) => t.proc.pid);
  }

  transcript(id: string): string | undefined {
    return this.terms.get(id)?.transcriptPath;
  }

  /** You have looked at a finished session and moved on, so it reads as idle rather than waiting. */
  markSeen(id: string): void {
    const term = this.terms.get(id);
    if (term && term.status === 'waiting' && !term.asking && !term.error && !term.interrupted) this.update(term, { status: 'idle' });
  }

  dismissReport(id: string): void {
    const term = this.terms.get(id);
    if (term?.report) this.update(term, { report: undefined });
  }

  private takeDecisions(term: Term): string[] {
    const from = term.decisionsFrom ?? 0;
    term.decisionsFrom = transcriptSize(term.transcriptPath);
    return term.transcriptPath ? decisionsSince(term.transcriptPath, from) : [];
  }

  /**
   * Holds `prompt` for terminal `id` until `afterId` finishes a turn. Returns why it was refused, or null.
   * If `afterId` has finished a turn and is not queued itself, the prompt goes out now.
   */
  queuePrompt(id: string, afterId: string, prompt: string): string | null {
    const term = this.terms.get(id);
    const after = this.terms.get(afterId);
    if (!term || !after || id === afterId) return 'Pick another session to wait for.';
    if (!prompt.trim()) return 'Write the prompt to send.';
    if (after.status === 'ended' || after.status === 'exited') return `${label(after)} is closed.`;
    for (let t: Term | undefined = after; t?.queued; t = this.terms.get(t.queued.afterId)) {
      if (t.queued.afterId === id) return `${label(after)} is already waiting on this session.`;
    }
    const ready = after.status !== 'working' && after.status !== 'starting' && !after.queued && !after.fresh && !after.background;
    this.update(term, { queued: { afterId, prompt, ready }, draft: undefined });
    this.fireReady();
    return null;
  }

  unqueue(id: string): void {
    const term = this.terms.get(id);
    if (term?.queued) this.update(term, { queued: undefined, draft: term.queued.prompt });
  }

  discardDraft(id: string): void {
    const term = this.terms.get(id);
    if (term?.draft) this.update(term, { draft: undefined });
  }

  /** Background work per session, from the renderer. A session whose last background work ended may have finished. */
  setBackground(running: Record<string, string>): void {
    for (const term of this.terms.values()) {
      const next = running[term.id];
      if (next === term.background) continue;
      term.background = next;
      if (!next && term.status === 'waiting') this.awaitFinish(term);
    }
  }

  /**
   * Releases dependants once `term` has stayed finished with nothing left running. The Stop hook alone is not enough:
   * a turn that leaves a shell running stops, then carries on when the shell ends.
   */
  private awaitFinish(term: Term): void {
    if (term.finishTimer) clearTimeout(term.finishTimer);
    term.finishTimer = setTimeout(() => {
      term.finishTimer = undefined;
      if (this.terms.get(term.id) !== term || term.status !== 'waiting' || term.background) return;
      this.releaseDependants(term, false);
      this.fireReady();
    }, FINISH_SETTLE_MS);
  }

  /** Dependants of a session that just finished a turn, errored or closed. */
  private settleQueues(changed: Term, prev: TermMeta | null): void {
    const closed = !prev || changed.status === 'ended' || changed.status === 'exited';
    if (closed) this.releaseDependants(changed, true);
    else if (prev.status === 'working' && changed.status === 'waiting') this.awaitFinish(changed);
  }

  private releaseDependants(changed: Term | TermMeta, closed: boolean): void {
    for (const t of this.terms.values()) {
      if (t.queued?.afterId !== changed.id || t.queued.ready) continue;
      let blocked: string | undefined;
      if (closed) blocked = `${label(changed)} closed`;
      else if (changed.error) blocked = `${label(changed)} hit an error`;
      this.update(t, { queued: { ...t.queued, ready: !blocked, blocked } });
    }
  }

  /** Types a prompt into Claude and sends it, as if pasted then Enter. */
  private submit(term: Term, prompt: string): void {
    this.update(term, { status: 'working', asking: false });
    // Claude reads a backslash right before Enter as a line break; a trailing space makes Enter submit.
    const text = prompt.endsWith('\\') ? `${prompt} ` : prompt;
    term.proc.write(PASTE_START + text + PASTE_END);
    setTimeout(() => {
      if (!term.exited) term.proc.write(ENTER);
    }, SUBMIT_DELAY_MS);
  }

  private fireReady(): void {
    for (const t of this.terms.values()) {
      if (!t.queued?.ready || t.exited) continue;
      if (t.status !== 'idle' && t.status !== 'waiting') continue;
      const prompt = t.queued.prompt;
      this.update(t, { queued: undefined });
      this.submit(t, prompt);
    }
  }

  setFavourite(id: string, on: boolean): void {
    const term = this.terms.get(id);
    if (term) this.update(term, { favourite: on || undefined });
  }

  rename(id: string, name: string): void {
    const term = this.terms.get(id);
    if (term) this.update(term, { name: name || undefined });
  }

  reorder(ids: string[]): void {
    const next = new Map<string, Term>();
    for (const id of ids) {
      const term = this.terms.get(id);
      if (term) next.set(id, term);
    }
    for (const [id, term] of this.terms) if (!next.has(id)) next.set(id, term);
    this.terms = next;
  }

  write(id: string, data: string): void {
    const term = this.terms.get(id);
    if (!term || term.exited) return;
    term.proc.write(data);
    if (term.asking && data.includes('\r')) this.update(term, { status: 'working', asking: false });
    else if (term.status === 'working' && (data === ESC || data === CTRL_C)) this.markInterrupted(term);
  }

  /** Claude runs no Stop hook when you interrupt it; without this the session would read Working until its next turn. */
  private markInterrupted(term: Term): void {
    const since = term.lastHookAt;
    setTimeout(() => {
      if (term.lastHookAt === since && term.status === 'working') this.update(term, { status: 'idle' });
    }, INTERRUPT_SETTLE_MS);
  }

  resize(id: string, cols: number, rows: number): void {
    const term = this.terms.get(id);
    if (!term || term.exited) return;
    if (cols < 2 || rows < 2) return;
    try {
      term.proc.resize(cols, rows);
    } catch {
      // The pty can be torn down between the check and the call.
    }
  }

  ack(id: string, bytes: number): void {
    const term = this.terms.get(id);
    if (!term) return;
    term.unacked = Math.max(0, term.unacked - bytes);
    if (term.paused && term.unacked <= LOW_WATER) {
      term.paused = false;
      this.resume(term);
    }
  }

  close(id: string, remember = true): void {
    const term = this.terms.get(id);
    if (!term) return;
    const saved = remember ? this.saved(term, fs.existsSync) : undefined;
    if (saved) this.closed = [...this.closed, { ...saved, state: undefined }].slice(-MAX_CLOSED);
    this.terms.delete(id);
    if (term.timer) clearTimeout(term.timer);
    if (term.finishTimer) clearTimeout(term.finishTimer);
    this.settleQueues(term, null);
    this.opts.onClose(id);
    const pid = term.proc.pid;
    try {
      term.proc.kill();
    } catch {
      // Already gone.
    }
    if (process.platform === 'win32' && !term.exited) this.hardKill(pid);
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) this.close(id, false);
  }

  /** ConPTY can leave the shell's children behind, so the whole tree goes. */
  private hardKill(pid: number): void {
    if (!pid) return;
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // Best effort.
    }
  }

  private pollTitles(): void {
    for (const term of this.terms.values()) {
      if (!term.transcriptPath || term.exited) continue;
      if (term.tokens && term.status === 'working') {
        const turnTokens = term.tokens.poll();
        if (turnTokens !== term.turnTokens) this.update(term, { turnTokens });
      }
      const info = transcriptInfo(term.transcriptPath);
      if (!info) continue;
      const title = info.title || undefined;
      if (title !== term.title || info.error !== Boolean(term.error)) this.update(term, { title, error: info.error });
    }
  }

  private update(term: Term, patch: Partial<Term>): void {
    const prev = meta(term);
    Object.assign(term, patch);
    const next = meta(term);
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    this.send(term, 'terminal:update', next);
    this.opts.onChange(next, prev);
    if (next.status !== prev.status) {
      this.settleQueues(term, prev);
      this.fireReady();
    }
  }

  private schedule(term: Term): void {
    if (term.timer) return;
    term.timer = setTimeout(() => {
      term.timer = null;
      this.flush(term);
    }, COALESCE_MS);
  }

  private flush(term: Term): void {
    if (!term.queue.length) return;
    const data = term.queue.length === 1 ? term.queue[0] : term.queue.join('');
    term.queue = [];
    term.unacked += data.length;
    this.send(term, 'terminal:data', { id: term.id, data });
    if (!term.paused && term.unacked >= HIGH_WATER) {
      term.paused = true;
      this.pause(term);
    }
  }

  private pause(term: Term): void {
    try {
      term.proc.pause();
    } catch {
      // Older pty builds without flow control.
    }
  }

  private resume(term: Term): void {
    try {
      term.proc.resume();
    } catch {
      // Same.
    }
  }

  private send(term: Term, channel: string, payload: unknown): void {
    if (term.wc.isDestroyed()) return;
    term.wc.send(channel, payload);
  }
}
