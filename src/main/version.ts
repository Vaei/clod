import { app } from 'electron';
import { readdirSync, readFileSync, statSync } from 'original-fs';
import { join } from 'path';

const newestMtime = (path: string): number => {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return readdirSync(path).reduce((max, name) => Math.max(max, newestMtime(join(path, name))), stat.mtimeMs);
};

/**
 * The version this build amounts to. A build sitting in its checkout's dist takes the checkout's
 * version while src is unchanged since packaging, as a release bump adds no code of its own.
 */
export function currentVersion(): string {
  const built = app.getVersion();
  if (!app.isPackaged) return built;
  const root = join(process.resourcesPath, '..', '..', '..');
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (pkg.name !== 'clod' || typeof pkg.version !== 'string') return built;
    // Electron's own fs reports a made-up mtime for an .asar; original-fs sees the real file.
    const packaged = statSync(app.getAppPath()).mtimeMs;
    return newestMtime(join(root, 'src')) <= packaged ? pkg.version : built;
  } catch {
    // Not inside a checkout.
    return built;
  }
}
