import { contextBridge, ipcRenderer } from 'electron';
import type { ClipboardContent, ClodApi, Note, OpenOptions, Prefs, TermMeta } from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: ClodApi = {
  listTerminals: () => ipcRenderer.invoke('terminals:list') as Promise<TermMeta[]>,
  openTerminal: (opts: OpenOptions) => ipcRenderer.invoke('terminals:open', opts) as Promise<TermMeta>,
  reopenClosed: () => ipcRenderer.invoke('terminals:reopen-closed') as Promise<TermMeta | null>,
  pickProject: () => ipcRenderer.invoke('project:pick') as Promise<TermMeta | null>,
  takeLaunch: () => ipcRenderer.invoke('launch:take') as Promise<TermMeta[]>,
  input: (id, data) => ipcRenderer.send('terminals:input', { id, data }),
  resize: (id, cols, rows) => ipcRenderer.send('terminals:resize', { id, cols, rows }),
  ack: (id, bytes) => ipcRenderer.send('terminals:ack', { id, bytes }),
  close: (id) => ipcRenderer.send('terminals:close', { id }),
  rename: (id, name) => ipcRenderer.send('terminals:rename', { id, name }),
  reorder: (ids) => ipcRenderer.send('terminals:reorder', ids),
  queuePrompt: (id, afterId, prompt) => ipcRenderer.invoke('terminals:queue', { id, afterId, prompt }) as Promise<string | null>,
  unqueue: (id) => ipcRenderer.send('terminals:unqueue', { id }),
  setBackground: (running) => ipcRenderer.send('terminals:background', running),
  discardDraft: (id) => ipcRenderer.send('terminals:discard-draft', { id }),
  setTyped: (id, text) => ipcRenderer.send('terminals:typed', { id, text }),
  openOverseer: (projectPath) => ipcRenderer.invoke('overseer:open', projectPath) as Promise<TermMeta>,
  setUnattended: (id, on) => ipcRenderer.send('terminals:unattended', { id, on }),
  setFavourite: (id, on) => ipcRenderer.send('terminals:favourite', { id, on }),
  markSeen: (id) => ipcRenderer.send('terminals:seen', { id }),
  dismissReport: (id) => ipcRenderer.send('terminals:dismiss-report', { id }),
  getProjects: () => ipcRenderer.invoke('projects:get') as Promise<string[]>,
  setProjects: (paths) => ipcRenderer.send('projects:set', paths),
  version: () => ipcRenderer.invoke('app:version') as Promise<string>,
  newerVersion: () => ipcRenderer.invoke('app:newer') as Promise<{ version: string; url: string } | null>,
  onNewerVersion: (cb) => subscribe('app:newer', cb),
  getPrefs: () => ipcRenderer.invoke('prefs:get') as Promise<Prefs>,
  setPrefs: (prefs) => ipcRenderer.invoke('prefs:set', prefs) as Promise<void>,
  readClipboard: () => ipcRenderer.invoke('clipboard:read') as Promise<ClipboardContent>,
  terminalMenu: (id, hasSelection, linkPath) => ipcRenderer.send('terminal:menu', { id, hasSelection, linkPath }),
  onMenuAction: (cb) => subscribe('terminal:menu-action', cb),
  writeClipboard: (text) => ipcRenderer.send('clipboard:write', text),
  copySessionName: (sessionId) => ipcRenderer.send('clipboard:session', sessionId),
  resolvePaths: (termId, paths) => ipcRenderer.invoke('paths:resolve', { termId, paths }) as Promise<(string | null)[]>,
  openPath: (fullPath) => ipcRenderer.send('paths:open', fullPath),
  getNotes: () => ipcRenderer.invoke('notes:get') as Promise<Note[]>,
  addNote: (owner, title) => ipcRenderer.invoke('notes:add', { owner, title }) as Promise<Note>,
  editNote: (id, patch) => ipcRenderer.send('notes:edit', { id, patch }),
  noteMenu: (id, owner) => ipcRenderer.send('notes:menu', { id, owner }),
  deleteNote: (id) => ipcRenderer.send('notes:delete', id),
  onNotes: (cb) => subscribe('notes:changed', cb),
  onConfirm: (cb) => subscribe('confirm:ask', cb),
  answerConfirm: (id, ok) => ipcRenderer.send('confirm:answer', { id, ok }),
  onData: (cb) => subscribe('terminal:data', cb),
  onUpdate: (cb) => subscribe('terminal:update', cb),
  onOpened: (cb) => subscribe('terminal:opened', cb)
};

contextBridge.exposeInMainWorld('clod', api);
