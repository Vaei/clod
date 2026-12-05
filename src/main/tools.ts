import type { Gate } from './gate';
import type { UnrealWatch } from './unreal';
import type { Tool } from './mcp';
import type { PtyManager } from './ptys';
import type { NotesStore } from './notes';
import { recentActivity } from './sessions';
import { noteOwner, type TermMeta } from '../shared/types';

/** Every session gets this, so a stuck Unreal process is dealt with instead of waiting on the user. */
export const SESSION_PROMPT = `You are running inside Clod, which coordinates Unreal Engine work between several Claude sessions.
If an Unreal Editor, -Cmd run or game process seems stuck or is in your way, call the clod unreal_processes tool:
it shows which session owns each one and whether it is hung. Close a hung one, your own, or an unowned one in your
project with stop_unreal_process, then carry on. Do not stop and wait for the user to close it.

Clod has a notes pane beside the terminal: tabbed text with markdown and code highlighting and a Copy all button.
Use the clod write_note tool, not Notepad, a scratch file or a code block in your reply, whenever you give the user
text to copy or paste elsewhere: a post, message, email, issue, PR description, a prompt for another session or for
later, a long command, or anything they asked you to open for them. Put only that text in the note, give the tab a
short title, then mention it in one line. Use scope "session" for this session's work and "shared" for anything meant
to outlive it or be used from another session, or wherever the user says. read_notes reads the user's tabs, e.g.
when they say a prompt or text is in their notes or scratchpad.

When a message from another session arrives and needs nothing from you, end the turn without writing anything:
no acknowledgement, no explanation of why you did not reply. Write only when you act on it or the user must know.`;

export const OVERSEER_PROMPT = `You are the overseer for this project inside Clod, an app running several Claude Code sessions side by side.
The user talks to you instead of to each session in this project. Use the clod tools to see what every session is doing,
read what it did, and send or queue prompts to it. Refer to sessions by name, not id, when talking to the user.
Before sending a prompt to a busy session, queue it instead. Builds and perf-sensitive Unreal work are
coordinated by Clod automatically; use locks to see who holds what. Keep replies short.`;

const label = (t: TermMeta) => t.name || t.title || 'New session';

const sameProject = (a: TermMeta, b: TermMeta) => a.projectPath.toLowerCase() === b.projectPath.toLowerCase();

/** The sessions an overseer may see and direct: the others in its own project. */
function scope(ptys: PtyManager, overseerId: string): TermMeta[] {
  const self = ptys.list().find((t) => t.id === overseerId);
  return self ? ptys.list().filter((t) => t.id !== overseerId && t.role !== 'overseer' && sameProject(t, self)) : [];
}

function find(ptys: PtyManager, overseerId: string, id: unknown): TermMeta {
  const term = scope(ptys, overseerId).find((t) => t.id === id);
  if (!term) throw new Error(`No session with id ${String(id)}. Call list_sessions for ids.`);
  return term;
}

const str = (description: string) => ({ type: 'string', description });

function lockTools(gate: Gate, termId: string): Tool[] {
  return [
    {
      name: 'locks',
      description: 'Who currently holds the Unreal build or perf lock across all Clod sessions.',
      inputSchema: { type: 'object', properties: {} },
      run: () => {
        const held = gate.status();
        return held.length ? held.map((h) => `${h.kind}: ${h.holder} (${h.reason})`).join('\n') : 'No locks held.';
      }
    },
    {
      name: 'claim_perf_lock',
      description:
        'Hold the perf lock across several commands, e.g. a whole profiling investigation, so no other session builds ' +
        'or runs perf work meanwhile. Release it with release_perf_lock when done.',
      inputSchema: { type: 'object', properties: { reason: str('What the perf work is') }, required: ['reason'] },
      run: (a) => gate.claim(termId, String(a.reason ?? 'perf work')) ?? 'Perf lock held.'
    },
    {
      name: 'release_perf_lock',
      description: 'Release a perf lock taken with claim_perf_lock.',
      inputSchema: { type: 'object', properties: {} },
      run: () => {
        gate.releaseClaim(termId);
        return 'Released.';
      }
    }
  ];
}

function overseerTools(ptys: PtyManager, self: TermMeta, open: (dir: string, parentId?: string) => TermMeta): Tool[] {
  return [
    {
      name: 'list_sessions',
      description: 'Every other session in this project: id, name, state, and anything queued or unattended.',
      inputSchema: { type: 'object', properties: {} },
      run: () =>
        scope(ptys, self.id)
          .map((t) => {
            const parts = [`${t.id}: ${label(t)}`, `state ${t.status}${t.asking ? ' (asking)' : ''}`];
            if (t.unattended) parts.push('unattended');
            if (t.queued) parts.push(`queued after ${t.queued.afterId}`);
            if (t.gate) parts.push(`held: ${t.gate}`);
            return parts.join(' | ');
          })
          .join('\n') || 'No sessions.'
    },
    {
      name: 'read_session',
      description: 'The last few prompts in a session with what Claude replied and which tools it ran.',
      inputSchema: {
        type: 'object',
        properties: { id: str('Session id from list_sessions'), turns: { type: 'number', description: 'How many prompts back, default 3' } },
        required: ['id']
      },
      run: (a) => {
        const term = find(ptys, self.id, a.id);
        const file = ptys.transcript(term.id);
        return file ? recentActivity(file, Number(a.turns ?? 3)) : 'No transcript yet.';
      }
    },
    {
      name: 'send_prompt',
      description: 'Send a prompt to an idle or waiting session now. Fails if it is working; use queue_prompt then.',
      inputSchema: { type: 'object', properties: { id: str('Session id'), prompt: str('The prompt') }, required: ['id', 'prompt'] },
      run: (a) => ptys.sendPrompt(find(ptys, self.id, a.id).id, String(a.prompt)) ?? 'Sent.'
    },
    {
      name: 'queue_prompt',
      description: 'Send a prompt to a session once another session finishes its current turn.',
      inputSchema: {
        type: 'object',
        properties: { id: str('Session that gets the prompt'), after_id: str('Session to wait for'), prompt: str('The prompt') },
        required: ['id', 'after_id', 'prompt']
      },
      run: (a) => ptys.queuePrompt(find(ptys, self.id, a.id).id, find(ptys, self.id, a.after_id).id, String(a.prompt)) ?? 'Queued.'
    },
    {
      name: 'set_unattended',
      description: 'Turn unattended mode on or off for a session. Unattended sessions decide instead of asking.',
      inputSchema: { type: 'object', properties: { id: str('Session id'), on: { type: 'boolean' } }, required: ['id', 'on'] },
      run: (a) => {
        ptys.setUnattended(find(ptys, self.id, a.id).id, Boolean(a.on));
        return a.on ? 'Unattended on.' : 'Unattended off.';
      }
    },
    {
      name: 'new_session',
      description: 'Start a new Claude session in this project, optionally with a first prompt.',
      inputSchema: { type: 'object', properties: { prompt: str('First prompt, optional') } },
      run: (a) => {
        const term = open(self.projectPath, self.id);
        if (a.prompt) ptys.queueWhenReady(term.id, String(a.prompt));
        return `Started ${term.id}.`;
      }
    }
  ];
}

function unrealTools(watch: UnrealWatch, termId: string, projectPath: string): Tool[] {
  return [
    {
      name: 'unreal_processes',
      description:
        'Running Unreal Editor, -Cmd and game processes: pid, project, which Clod session owns it, and whether it is hung ' +
        '(not responding, or a -Cmd run with no CPU activity).',
      inputSchema: { type: 'object', properties: {} },
      run: async () => {
        await watch.refresh();
        return watch.describe();
      }
    },
    {
      name: 'stop_unreal_process',
      description:
        'Close an Unreal process by pid. Allowed when it is hung, is yours, or has no owner and belongs to your project; ' +
        'otherwise it says who owns it.',
      inputSchema: { type: 'object', properties: { pid: { type: 'number' } }, required: ['pid'] },
      run: (a) => watch.stop(termId, projectPath, Number(a.pid))
    }
  ];
}

/** reveal: the note a session just wrote, so the pane can open on it. */
export type NotesAccess = { store: NotesStore; changed: (reveal?: { noteId: string; termId: string }) => void };

function noteTools(notes: NotesAccess, self: TermMeta): Tool[] {
  const scopeOf = (a: Record<string, unknown>) => (a.scope === 'shared' ? undefined : noteOwner(self));
  const scopeProp = { type: 'string', enum: ['session', 'shared'], description: 'session (default): this session only. shared: every session, kept until the user deletes it.' };
  return [
    {
      name: 'write_note',
      description:
        "Put text in a tab of Clod's notes pane, where the user can copy it with one click or paste it into a prompt. " +
        'Use it for anything the user will copy or paste elsewhere. A tab with the same title in that scope is replaced, ' +
        'or appended to with append: true; otherwise a new tab is made.',
      inputSchema: {
        type: 'object',
        properties: {
          title: str('Short tab title, e.g. "Reddit post" or "Next prompt"'),
          text: str('The text, exactly as the user should copy it'),
          scope: scopeProp,
          language: str('Highlighting: markdown (default), or a language name such as json, cpp, python, bash'),
          append: { type: 'boolean', description: 'Add to the end of an existing tab instead of replacing it' }
        },
        required: ['title', 'text']
      },
      run: (a) => {
        const note = notes.store.write(scopeOf(a), String(a.title), String(a.text), Boolean(a.append), a.language ? String(a.language) : undefined);
        notes.changed({ noteId: note.id, termId: self.id });
        return `Wrote the "${note.title}" ${note.owner ? 'session' : 'shared'} tab in the notes pane.`;
      }
    },
    {
      name: 'read_notes',
      description: "Read the user's notes pane. Without a title, lists the tabs in both scopes; with one, returns that tab's text.",
      inputSchema: { type: 'object', properties: { title: str('Tab title to read'), scope: scopeProp } },
      run: (a) => {
        const session = notes.store.inScope(noteOwner(self));
        const shared = notes.store.inScope(undefined);
        if (a.title) {
          const want = String(a.title).trim().toLowerCase();
          const pool = a.scope === 'shared' ? shared : a.scope === 'session' ? session : [...session, ...shared];
          const note = pool.find((n) => n.title.trim().toLowerCase() === want);
          if (!note) throw new Error(`No tab titled "${String(a.title)}". Call read_notes without a title to list them.`);
          return note.text || '(empty)';
        }
        const lines = (list: typeof shared) => list.map((n) => `- ${n.title} (${n.text.length} chars)`).join('\n') || '- none';
        return `Session tabs:\n${lines(session)}\nShared tabs:\n${lines(shared)}`;
      }
    }
  ];
}

export function toolsFor(
  termId: string,
  ptys: PtyManager,
  gate: Gate,
  watch: UnrealWatch,
  agentLocks: boolean,
  open: (dir: string, parentId?: string) => TermMeta,
  notes: NotesAccess
): Tool[] {
  const self = ptys.list().find((t) => t.id === termId);
  const overseer = self?.role === 'overseer';
  const locks = agentLocks || overseer ? lockTools(gate, termId) : [];
  const unreal = self ? unrealTools(watch, termId, self.projectPath) : [];
  const notepad = self ? noteTools(notes, self) : [];
  return overseer && self ? [...overseerTools(ptys, self, open), ...locks, ...unreal, ...notepad] : [...locks, ...unreal, ...notepad];
}
