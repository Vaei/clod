const { app } = require('electron');
const pty = require('node-pty');

app.disableHardwareAcceleration = null;
app.whenReady().then(() => {
  let out = '';
  const t0 = Date.now();
  const p = pty.spawn('C:\\Program Files\\Git\\bin\\bash.exe', ['--login', '-i'], {
    cols: 100,
    rows: 30,
    cwd: 'D:\\Applications\\Clod',
    env: { ...process.env, TERM: 'xterm-256color' }
  });
  p.onData((d) => {
    out += d;
    if (!p._sent) {
      p._sent = true;
      p.write('claude --version\r');
    }
  });
  p.onExit((e) => {
    console.log('EXIT', e.exitCode);
    console.log(JSON.stringify(out.slice(0, 1500)));
    app.quit();
  });
  setTimeout(() => {
    console.log('TIMEOUT');
    console.log(JSON.stringify(out.slice(0, 1500)));
    app.quit();
  }, 15000);
  setTimeout(() => p.write('exit\r'), 12000);
});
