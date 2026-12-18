const { app, BrowserWindow, dialog } = require('electron');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const createClient = require('../backend/src/client');
const createServer = require('../backend/src/server');

let server;
let shuttingDown = false;

function routerUri() {
  const configDir = app.isPackaged
    ? process.env.PORTABLE_EXECUTABLE_DIR || app.getPath('userData')
    : app.getAppPath();
  let settings = {};
  try {
    settings = parseEnv(readFileSync(path.join(configDir, '.env'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return process.env.ROUTER_URI ?? settings.ROUTER_URI ?? 'http://192.168.1.1';
}

async function start() {
  const uri = routerUri();
  server = createServer({ connect: password => createClient(uri, password) });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const url = `http://127.0.0.1:${server.address().port}/`;
  const window = new BrowserWindow({
    width: 1280,
    height: 850,
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await window.loadURL(url);
}

app.whenReady().then(start).catch(error => {
  if (shuttingDown) return;
  dialog.showErrorBox('Midnight Router Manager', error.message);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (!server) return;
  event.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => app.exit(), 12000);
  void server.shutdown().finally(() => {
    clearTimeout(deadline);
    app.exit();
  });
});
