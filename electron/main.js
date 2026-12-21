'use strict';

const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('path');

const ONLINE_URL = 'https://emberfall-rq16.onrender.com/play.html';

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 900,
    minHeight: 600,
    title: 'Эмберфолл',
    backgroundColor: '#120d0a',
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Игра работает локально из file:// и должна иметь доступ к localStorage.
      webSecurity: false,
      spellcheck: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'play.html'));

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

function openOnline() {
  shell.openExternal(ONLINE_URL).catch(() => {});
}

app.whenReady().then(() => {
  createWindow();

  // Ctrl+O — открыть онлайн-версию в системном браузере.
  const { Menu } = require('electron');
  const template = [
    {
      label: 'Игра',
      submenu: [
        { label: 'Перезапустить', accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow) mainWindow.reload(); } },
        { label: 'Онлайн-версия в браузере', accelerator: 'CmdOrCtrl+O', click: openOnline },
        { type: 'separator' },
        { label: 'Полный экран', accelerator: 'F11', click: () => { if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen()); } },
        { type: 'separator' },
        { label: 'Выход', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

process.on('uncaughtException', (err) => {
  console.error('[Emberfall]', err);
  if (mainWindow && !mainWindow.isDestroyed()) {
    dialog.showErrorBox('Эмберфолл', String(err && err.message ? err.message : err));
  }
});
