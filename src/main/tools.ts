import type { Gate } from './gate';
import type { UnrealWatch } from './unreal';
import type { Tool } from './mcp';
import type { PtyManager } from './ptys';
import { recentActivity } from './sessions';
import type { TermMeta } from '../shared/types';

/** Every session gets this, so a stuck Unreal process is dealt with instead of waiting on the user. */
export const SESSION_PROMPT = `You are running inside Clod, which coordinates Unreal Engine work between several Claude sessions.
If an Unreal Editor, -Cmd run or game process seems stuck or is in your way, call the clod unreal_processes tool:
it shows which session owns each one and whether it is hung. Close a hung one, your own, or an unowned one in your
project with stop_unreal_process, then carry on. Do not stop and wait for the user to close it.`;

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

function overseerTools(ptys: PtyManager, self: TermMeta, open: (dir: string) => TermMeta): Tool[] {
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
        const term = open(self.projectPath);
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

export function toolsFor(
  termId: string,
  ptys: PtyManager,
  gate: Gate,
  watch: UnrealWatch,
  agentLocks: boolean,
  open: (dir: string) => TermMeta
): Tool[] {
  const self = ptys.list().find((t) => t.id === termId);
  const overseer = self?.role === 'overseer';
  const locks = agentLocks || overseer ? lockTools(gate, termId) : [];
  const unreal = self ? unrealTools(watch, termId, self.projectPath) : [];
  return overseer && self ? [...overseerTools(ptys, self, open), ...locks, ...unreal] : [...locks, ...unreal];
}
