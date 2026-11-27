// Adds or removes "Open with Clod" on folders, folder backgrounds and drives in Explorer, and a Start menu shortcut (current user only).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const exe = path.resolve(__dirname, '..', 'dist', 'win-unpacked', 'Clod.exe');
const icon = path.join(path.dirname(exe), 'resources', 'icon.ico');
const KEYS = [
  ['HKCU\\Software\\Classes\\Directory\\shell\\Clod', '%1'],
  ['HKCU\\Software\\Classes\\Directory\\Background\\shell\\Clod', '%V'],
  ['HKCU\\Software\\Classes\\Drive\\shell\\Clod', '%1']
];

const shortcut = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Clod.lnk');

function createShortcut() {
  const ps = [
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CLOD_LNK)',
    '$s.TargetPath = $env:CLOD_EXE',
    '$s.WorkingDirectory = Split-Path $env:CLOD_EXE',
    '$s.Description = "Claude Code sessions side by side"',
    '$s.Save()'
  ].join('; ');
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    env: { ...process.env, CLOD_LNK: shortcut, CLOD_EXE: exe },
    stdio: ['ignore', 'ignore', 'pipe']
  });
}

const reg = (...args) => execFileSync('reg', args, { stdio: ['ignore', 'ignore', 'pipe'] });

if (process.argv[2] === 'uninstall') {
  for (const [key] of KEYS) {
    try {
      reg('delete', key, '/f');
    } catch {
      // Not registered.
    }
  }
  fs.rmSync(shortcut, { force: true });
  console.log('Removed "Open with Clod" and the Start menu shortcut.');
} else {
  if (!fs.existsSync(exe)) {
    console.error(`${exe} not found. Run "npm run package" first.`);
    process.exit(1);
  }
  for (const [key, arg] of KEYS) {
    reg('add', key, '/ve', '/d', 'Open with Clod', '/f');
    reg('add', key, '/v', 'Icon', '/d', fs.existsSync(icon) ? icon : `"${exe}",0`, '/f');
    reg('add', `${key}\\command`, '/ve', '/d', `"${exe}" "${arg}"`, '/f');
  }
  createShortcut();
  console.log(`Registered "Open with Clod" and the Start menu shortcut -> ${exe}`);
}
