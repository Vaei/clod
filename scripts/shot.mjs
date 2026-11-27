import { execSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 9333;
const OUT = path.join(process.cwd(), 'shots');
const DEMO = path.join(os.tmpdir(), 'opencode', 'clod-demo');
const CONFIG = path.join(process.env.APPDATA ?? '', 'clod', 'projects.json');
const electronPath = (await import('electron')).default;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readConfig() {
  try {
    const list = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeConfig(list) {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(list, null, 2));
}

function countClaude() {
  try {
    const out = execSync('tasklist /fi "imagename eq claude.exe" /nh', { encoding: 'utf8' });
    return out.split('\n').filter((l) => l.toLowerCase().includes('claude.exe')).length;
  } catch {
    return -1;
  }
}

fs.mkdirSync(DEMO, { recursive: true });
writeConfig([...readConfig().filter((p) => p !== DEMO), DEMO]);

async function targets() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {
      // Devtools endpoint not up yet.
    }
    await sleep(250);
  }
  throw new Error('no page target');
}

function client(url) {
  const ws = new WebSocket(url);
  let next = 0;
  const pending = new Map();
  const events = [];
  const ready = new Promise((resolve) => ws.addEventListener('open', () => resolve()));
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, events, ready, close: () => ws.close() };
}

const child = spawn(electronPath, ['.', `--remote-debugging-port=${PORT}`], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe']
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d.toString()));

let cdp = null;

try {
  const page = await targets();
  cdp = client(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(1200);

  fs.mkdirSync(OUT, { recursive: true });

  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
  };

  const evaluate = async (expression) => {
    const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) return 'EXCEPTION ' + JSON.stringify(res.exceptionDetails).slice(0, 600);
    return res.result.value;
  };

  const state = () =>
    evaluate(`(() => {
      const tabs = [...document.querySelectorAll('.tab')].map(t => t.querySelector('.tab-title').textContent + (t.classList.contains('active') ? '*' : ''));
      const groups = [...document.querySelectorAll('.group-name')].map(g => g.textContent);
      return JSON.stringify({ tabs, groups: groups.length, rows: document.querySelectorAll('.row').length, empty: !!document.querySelector('.empty') });
    })()`);

  const clickGroupAdd = () =>
    evaluate(`(() => {
      const target = [...document.querySelectorAll('.group')].find(h => h.querySelector('.group-name').textContent === 'clod-demo');
      if (!target) return 'no group';
      target.querySelector('.group-add').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return 'ok';
    })()`);

  const started = Date.now();
  console.log('initial', await state(), 'in', Date.now() - started, 'ms');
  await shot('01-empty.png');

  console.log('open1', await clickGroupAdd());
  await sleep(5000);
  console.log('after first open', await state());
  await shot('02-first.png');

  console.log('open2', await clickGroupAdd());
  await sleep(3000);
  console.log('after second open', await state());

  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', code: 'PageUp', ctrlKey: true, bubbles: true }))`);
  await sleep(500);
  console.log('after ctrl+pgup', await state());
  await shot('03-switched.png');

  // Flood one terminal the way a build does, then measure frame pacing.
  const id = await evaluate(`document.querySelector('.tab.active').dataset.terminalId`);
  await evaluate(`(() => {
    window.__lag = { max: 0, frames: 0, last: performance.now() };
    const tick = () => { const now = performance.now(); const d = now - window.__lag.last; window.__lag.last = now; if (d > window.__lag.max) window.__lag.max = d; window.__lag.frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  })()`);
  await evaluate(
    `window.clod.input(${JSON.stringify(id)}, 'for i in $(seq 1 200000); do echo build-line $i; done; echo FLOOD-DONE\\r')`
  );
  await sleep(6000);
  const lag = await evaluate('JSON.stringify(window.__lag)');
  console.log('frame pacing during flood:', lag);
  await shot('04-flood.png');

  const beforeClose = countClaude();
  await evaluate(`document.querySelector('.tab.active .tab-close').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await sleep(2500);
  const afterClose = countClaude();
  console.log('claude processes before/after closing a tab:', beforeClose, afterClose);

  const errors = cdp.events
    .filter(
      (e) =>
        e.method === 'Runtime.exceptionThrown' ||
        (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
    )
    .map((e) => JSON.stringify(e.params).slice(0, 400));
  console.log('console errors:', errors.length ? errors : 'none');
  if (stderr.trim()) console.log('stderr:', stderr.slice(0, 1200));
} finally {
  if (cdp) cdp.close();
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  await sleep(1200);
  writeConfig(readConfig().filter((p) => p !== DEMO));
  const encoded = DEMO.replace(/[^a-zA-Z0-9]/g, '-');
  fs.rmSync(path.join(os.homedir(), '.claude', 'projects', encoded), { recursive: true, force: true });
  fs.rmSync(DEMO, { recursive: true, force: true });
}
process.exit(0);
