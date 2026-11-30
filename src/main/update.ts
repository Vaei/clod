import { currentVersion } from './version';

const REPO = 'Vaei/clod';
const CHECK_EVERY_MS = 6 * 60 * 60_000;
export const CHANGELOG_URL = `https://github.com/${REPO}#changelog`;

type Version = [number, number, number];

const parse = (v: string): Version | null => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

const newer = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The highest vMAJOR.MINOR.HOTFIX tag on GitHub when it is newer than this build, else null. */
async function latestTag(): Promise<string | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/tags?per_page=100`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Clod' }
    });
    if (!res.ok) return null;
    const tags = (await res.json()) as Array<{ name: string }>;
    const current = parse(currentVersion());
    const best = tags
      .map((t) => parse(t.name))
      .filter((v): v is Version => Boolean(v))
      .sort(newer)
      .pop();
    return best && current && newer(best, current) > 0 ? best.join('.') : null;
  } catch {
    // Offline or rate limited; try again next time.
    return null;
  }
}

/** Checks now and every few hours while `enabled` says so, reporting a newer version once found. */
export function watchForUpdates(enabled: () => boolean, onNewer: (version: string) => void): void {
  const check = async () => {
    if (!enabled()) return;
    const version = await latestTag();
    if (version) onNewer(version);
  };
  void check();
  setInterval(() => void check(), CHECK_EVERY_MS);
}
