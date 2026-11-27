import { execFile } from 'node:child_process';
import os from 'node:os';

const ABOVE_NORMAL = os.constants.priority.PRIORITY_ABOVE_NORMAL;
// Git's bin\bash.exe launches usr\bin\bash.exe, which launches claude: the terminal's pid is a grandparent or further.
const MAX_DEPTH = 6;

/**
 * Raises claude.exe processes started from any of `shellPids` (the Git Bash each terminal runs) to Above Normal, so
 * typing stays responsive while builds load the CPU. Windows starts their children at Normal, so builds and other
 * commands Claude runs do not inherit it.
 */
export function boostClaude(shellPids: number[]): Promise<number> {
  if (!shellPids.length) return Promise.resolve(0);
  const script =
    "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }";
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 }, (err, out) => {
      if (err) return resolve(0);
      const parent = new Map<number, number>();
      const claude: number[] = [];
      for (const line of String(out).split(/\r?\n/)) {
        const [pid, ppid, name] = line.trim().split(' ');
        if (!pid) continue;
        parent.set(Number(pid), Number(ppid));
        if (name?.toLowerCase() === 'claude.exe') claude.push(Number(pid));
      }
      let boosted = 0;
      for (const pid of claude) {
        let up = parent.get(pid);
        for (let depth = 0; up && depth < MAX_DEPTH && !shellPids.includes(up); depth++) up = parent.get(up);
        if (!up || !shellPids.includes(up)) continue;
        try {
          if (os.getPriority(pid) !== ABOVE_NORMAL) os.setPriority(pid, ABOVE_NORMAL);
          boosted++;
        } catch {
          // Exited between the query and the call.
        }
      }
      resolve(boosted);
    });
  });
}

/** Clod's own processes: the window has to draw the echo too. */
export function boostSelf(pids: number[]): void {
  for (const pid of pids) {
    try {
      os.setPriority(pid, ABOVE_NORMAL);
    } catch {
      // A helper process that already went away.
    }
  }
}
