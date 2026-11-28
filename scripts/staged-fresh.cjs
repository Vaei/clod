// Exits 0 when the staged build in dist-next is newer than every source file, 1 when it is missing or stale.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const staged = path.join(root, 'dist-next', 'win-unpacked', 'resources', 'app.asar');

function newest(p) {
  const stat = fs.statSync(p);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return fs.readdirSync(p).reduce((max, name) => Math.max(max, newest(path.join(p, name))), stat.mtimeMs);
}

try {
  const built = fs.statSync(staged).mtimeMs;
  const sources = Math.max(newest(path.join(root, 'src')), newest(path.join(root, 'package.json')));
  process.exit(built >= sources ? 0 : 1);
} catch {
  process.exit(1);
}
