import { execFile } from 'node:child_process';

export type UnrealProcess = {
  pid: number;
  name: string;
  project: string;
  startedAt: number;
  /** Seconds of CPU at the last scan, and since when it has not moved. */
  cpu: number;
  cpuIdleSince: number;
  responding: boolean;
  notRespondingSince?: number;
  owner?: string;
  hung: boolean;
  why?: string;
};

const SCAN_MS = 30_000;
// Below this many CPU seconds of change between scans, the process counts as doing nothing.
const IDLE_CPU = 0.5;
const NOT_RESPONDING_HUNG_MS = 5 * 60_000;
const CMD_IDLE_HUNG_MS = 20 * 60_000;

const SCRIPT =
  "$p = Get-Process -Name 'UnrealEditor*','UnrealGame*' -ErrorAction SilentlyContinue; " +
  "$c = @{}; Get-CimInstance Win32_Process -Filter \"Name LIKE 'Unreal%'\" | ForEach-Object { $c[[int]$_.ProcessId] = $_.CommandLine }; " +
  "$p | ForEach-Object { '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.Id, $_.ProcessName, [int64]($_.StartTime.ToFileTimeUtc()), $_.CPU, $_.Responding, $c[$_.Id] }";

function scan(): Promise<Array<Omit<UnrealProcess, 'cpuIdleSince' | 'hung' | 'owner' | 'notRespondingSince'>>> {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 20000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(
        String(out)
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const [pid, name, start, cpu, responding, ...cmd] = line.split('|');
            const command = cmd.join('|');
            const project = /([A-Za-z]:[\\/][^"|]*?\.uproject)/i.exec(command)?.[1] ?? '';
            return {
              pid: Number(pid),
              name,
              project,
              // FILETIME: 100 ns ticks since 1601.
              startedAt: Number(start) / 10_000 - 11_644_473_600_000,
              cpu: Number(cpu) || 0,
              responding: responding === 'True'
            };
          })
      );
    });
  });
}

/**
 * Watches Unreal processes so a stuck one does not leave every session waiting on the user: it tracks who started
 * each one, marks it hung when Windows reports it not responding (or a -Cmd run stops using CPU), and can close it.
 */
export class UnrealWatch {
  private procs = new Map<number, UnrealProcess>();
  private launches: Array<{ termId: string; project: string; at: number }> = [];

  constructor(
    private ownerLabel: (termId: string) => string | null,
    private autoClose: () => boolean,
    private onClosed: (p: UnrealProcess) => void
  ) {
    setInterval(() => void this.refresh(), SCAN_MS);
  }

  /** A session ran a command that starts Unreal for `project`; processes started soon after are its. */
  noteLaunch(termId: string, command: string): void {
    if (!/Unreal(Editor|Game)/i.test(command)) return;
    const project = /([A-Za-z]:[\\/][^"'\s]*?\.uproject)/i.exec(command)?.[1] ?? '';
    this.launches.push({ termId, project: project.replace(/\//g, '\\').toLowerCase(), at: Date.now() });
    this.launches = this.launches.slice(-50);
  }

  async refresh(): Promise<UnrealProcess[]> {
    const now = Date.now();
    const seen = await scan();
    const next = new Map<number, UnrealProcess>();
    for (const s of seen) {
      const prev = this.procs.get(s.pid);
      const cpuIdleSince = prev && Math.abs(s.cpu - prev.cpu) < IDLE_CPU ? prev.cpuIdleSince : now;
      const notRespondingSince = s.responding ? undefined : (prev?.notRespondingSince ?? now);
      const owner = this.ownerOf(s.project, s.startedAt);
      const isCmd = /-Cmd$/i.test(s.name);
      let why: string | undefined;
      if (notRespondingSince && now - notRespondingSince >= NOT_RESPONDING_HUNG_MS) {
        why = `not responding for ${Math.round((now - notRespondingSince) / 60000)} min`;
      } else if (isCmd && now - cpuIdleSince >= CMD_IDLE_HUNG_MS) {
        why = `no CPU activity for ${Math.round((now - cpuIdleSince) / 60000)} min`;
      }
      next.set(s.pid, { ...s, cpuIdleSince, notRespondingSince, owner, hung: Boolean(why), why });
    }
    this.procs = next;
    if (this.autoClose()) for (const p of next.values()) if (p.hung) this.kill(p);
    return [...next.values()];
  }

  list(): UnrealProcess[] {
    return [...this.procs.values()];
  }

  /**
   * Closes `pid` for session `termId` when it is hung, is that session's own, or has no owner and belongs to the
   * session's project. A healthy editor of another project, or one you opened yourself elsewhere, is left alone.
   */
  async stop(termId: string, callerProject: string, pid: number): Promise<string> {
    await this.refresh();
    const p = this.procs.get(pid);
    if (!p) return `No Unreal process ${pid} is running.`;
    const ownerName = p.owner ? this.ownerLabel(p.owner) : null;
    // The .uproject's folder against the session's folder, either containing the other.
    const dir = p.project.replace(/\//g, '\\').toLowerCase().replace(/\\[^\\]+$/, '');
    const caller = callerProject.toLowerCase();
    const sameProject = Boolean(dir) && (dir.startsWith(caller) || caller.startsWith(dir));
    if (!p.hung && p.owner !== termId && (ownerName || !sameProject)) {
      return ownerName
        ? `${p.name} ${pid} belongs to ${ownerName} and is not hung. Ask that session, or wait.`
        : `${p.name} ${pid} is responding and is not in your project. Leave it.`;
    }
    this.kill(p);
    return `Closed ${p.name} ${pid}${p.why ? ` (${p.why})` : ''}.`;
  }

  describe(): string {
    const list = this.list();
    if (!list.length) return 'No Unreal processes running.';
    const now = Date.now();
    return list
      .map((p) => {
        const owner = p.owner ? this.ownerLabel(p.owner) : null;
        const state = p.hung ? `HUNG: ${p.why}` : p.responding ? `alive, CPU idle ${Math.round((now - p.cpuIdleSince) / 60000)} min` : 'not responding';
        return `${p.pid} ${p.name} ${p.project || '(no project)'} | started ${Math.round((now - p.startedAt) / 60000)} min ago | owner ${owner ?? 'none'} | ${state}`;
      })
      .join('\n');
  }

  private ownerOf(project: string, startedAt: number): string | undefined {
    const key = project.replace(/\//g, '\\').toLowerCase();
    // The latest launch for this project shortly before the process started.
    const match = [...this.launches]
      .reverse()
      .find((l) => (!l.project || l.project === key) && startedAt >= l.at - 5000 && startedAt - l.at < 5 * 60_000);
    return match && this.ownerLabel(match.termId) ? match.termId : undefined;
  }

  private kill(p: UnrealProcess): void {
    execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => this.onClosed(p));
    this.procs.delete(p.pid);
  }
}
