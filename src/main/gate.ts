import { execFile } from 'node:child_process';
import type { Prefs } from '../shared/types';

export type Need = { build: boolean; perf: boolean };

const BUILD = /\b(Build\.(bat|sh|command)|UnrealBuildTool|RunUAT|AutomationTool|BuildCookRun)\b/i;
const TRACE = /-trace(file|host)?=|UnrealInsights/i;
const GAME_RUN = /UnrealEditor(\.exe)?["']?\s[^|&;]*\s-game\b|-benchmark\b|-csvprofile\b|ExecCmds=["']?[^"']*\bstat\b/i;

/** What a shell command needs exclusive use of, under the current preferences. */
export function classify(command: string, prefs: Prefs['coordination']): Need {
  return {
    build: BUILD.test(command),
    perf: (prefs.insights && TRACE.test(command)) || (prefs.gameRuns && GAME_RUN.test(command))
  };
}

/** editors: the folder of each open Unreal Editor's project, lowercased. */
type Running = { building: boolean; perf: boolean; editors: string[] };

let scanned: { at: number; result: Running } | null = null;

/** Unreal processes already running, whoever started them: builds in the background or by hand count too. */
export function scanProcesses(): Promise<Running> {
  if (scanned && Date.now() - scanned.at < 2000) return Promise.resolve(scanned.result);
  const script =
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'dotnet|Unreal|AutomationTool' } | " +
    "ForEach-Object { $_.Name + '|' + $_.CommandLine }";
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (err, out) => {
      const lines = err ? [] : String(out).split(/\r?\n/).filter(Boolean);
      const result: Running = {
        building: lines.some((l) => /UnrealBuildTool|AutomationTool/i.test(l)),
        perf: lines.some((l) => /^Unreal(Editor|Game)[^|]*\|.*(-trace(file|host)?=|-benchmark|-csvprofile)/i.test(l)),
        editors: lines
          .filter((l) => /^UnrealEditor\.exe\|/i.test(l) && !/-game\b/i.test(l))
          .map((l) => /([A-Za-z]:[\\/][^"|]*?)[\\/][^\\/"|]+\.uproject/i.exec(l)?.[1])
          .filter((dir): dir is string => Boolean(dir))
          .map((dir) => dir.replace(/\//g, '\\').toLowerCase())
      };
      scanned = { at: Date.now(), result };
      resolve(result);
    });
  });
}

type Hold = { termId: string; kind: 'build' | 'perf'; toolUseId?: string; reason: string; until?: number };

// A just-allowed command keeps its lock this long even if its process has not shown up in a scan yet.
const STARTUP_GRACE_MS = 20_000;
// Long enough for a build started in the background to appear in the process scan.
const FINISH_GRACE_MS = 5_000;
const POLL_MS = 3000;
const GIVE_UP_MS = 55 * 60_000;

export class Gate {
  private holds: Hold[] = [];

  private overrides = new Set<string>();

  constructor(
    private prefs: () => Prefs['coordination'],
    private label: (termId: string) => string,
    /** Whether a live session works in `dir`; an editor nobody in Clod owns holds nothing. */
    private ownedBy: (dir: string) => boolean
  ) {}

  /** Lets a held command run now, for when the reason it waits is stale. */
  override(termId: string): void {
    this.overrides.add(termId);
  }

  /** The turn ended, so no command of this session is still running under its lock. */
  releaseToolHolds(termId: string): void {
    this.holds = this.holds.filter((h) => !(h.termId === termId && (h.toolUseId || h.until !== undefined)));
  }

  status(): Array<{ kind: string; holder: string; reason: string }> {
    this.expire();
    return this.holds.map((h) => ({ kind: h.kind, holder: this.label(h.termId), reason: h.reason }));
  }

  /** Why `need` cannot run now for `termId`, or null when it can. */
  private async blocker(termId: string, projectPath: string, need: Need): Promise<string | null> {
    this.expire();
    const other = this.holds.filter((h) => h.termId !== termId);
    const build = other.find((h) => h.kind === 'build');
    const perf = other.find((h) => h.kind === 'perf');
    if (need.build && build) return `${this.label(build.termId)} is building`;
    if (need.build && perf) return `${this.label(perf.termId)} is doing perf-sensitive work (${perf.reason})`;
    if (need.perf && build) return `${this.label(build.termId)} is building`;
    if (need.perf && perf) return `${this.label(perf.termId)} is doing perf-sensitive work (${perf.reason})`;
    const running = await scanProcesses();
    if ((need.build || need.perf) && running.building) return 'an Unreal build is running';
    if (need.build && running.perf) return 'a perf capture is running';
    if (need.build && this.prefs().editorBlocksBuilds) {
      // The editor's own project builds through it (or Live Coding); only other projects wait for it.
      const own = projectPath.toLowerCase();
      const other = running.editors.find((dir) => !own.startsWith(dir) && !dir.startsWith(own) && this.ownedBy(dir));
      if (other) return `Unreal Editor for ${other.split('\\').pop()} is open`;
    }
    return null;
  }

  /**
   * Resolves once the command may run, after taking its lock, or with the reason it gave up.
   * `onWait` reports why it is waiting; `aborted` stops waiting when the session interrupts the call.
   */
  async acquire(
    termId: string,
    projectPath: string,
    toolUseId: string | undefined,
    command: string,
    onWait: (why: string | null) => void,
    aborted: () => boolean
  ): Promise<string | null> {
    const prefs = this.prefs();
    if (!prefs.enabled) return null;
    const need = classify(command, prefs);
    if (!need.build && !need.perf) return null;

    const started = Date.now();
    for (;;) {
      if (aborted()) return 'cancelled';
      const why = this.overrides.delete(termId) ? null : await this.blocker(termId, projectPath, need);
      if (!why) break;
      onWait(why);
      if (Date.now() - started > GIVE_UP_MS) {
        onWait(null);
        return `Waited ${Math.round(GIVE_UP_MS / 60000)} min because ${why}. Try again later or ask the user.`;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    onWait(null);
    const until = Date.now() + STARTUP_GRACE_MS;
    if (need.build) this.holds.push({ termId, kind: 'build', toolUseId, reason: 'build', until });
    if (need.perf) this.holds.push({ termId, kind: 'perf', toolUseId, reason: 'perf run', until });
    return null;
  }

  /** The command finished; its process may still be running, which the process scan covers. */
  finished(termId: string, toolUseId?: string): void {
    for (const h of this.holds) {
      if (h.termId === termId && h.toolUseId && h.toolUseId === toolUseId) {
        h.toolUseId = undefined;
        h.until = Date.now() + FINISH_GRACE_MS;
      }
    }
    this.expire();
  }

  /** A lock an agent asked for itself, held until it releases it or the session ends. */
  claim(termId: string, reason: string): string | null {
    const other = this.holds.find((h) => h.termId !== termId);
    if (other) return `${this.label(other.termId)} holds the ${other.kind} lock (${other.reason})`;
    this.holds = this.holds.filter((h) => !(h.termId === termId && h.kind === 'perf' && !h.toolUseId && !h.until));
    this.holds.push({ termId, kind: 'perf', reason });
    return null;
  }

  releaseClaim(termId: string): void {
    this.holds = this.holds.filter((h) => !(h.termId === termId && !h.toolUseId && h.until === undefined));
  }

  release(termId: string): void {
    this.holds = this.holds.filter((h) => h.termId !== termId);
  }

  private expire(): void {
    const now = Date.now();
    // A command lock lives while its tool call runs, then for the startup grace; agent claims live until released.
    this.holds = this.holds.filter((h) => h.toolUseId || h.until === undefined || h.until > now);
  }
}
