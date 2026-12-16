import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;

const RELEASES_URL = 'https://github.com/tommiekleijer/claude-ui/releases/latest';
const LATEST_RELEASE_API = 'https://api.github.com/repos/tommiekleijer/claude-ui/releases/latest';

const isNewerVersion = (latest: string, current: string) => {
  const a = latest.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = current.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) {
      return (a[i] ?? 0) > (b[i] ?? 0);
    }
  }
  return false;
};

const formatUpdateError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('app-update.yml') || message.includes('ENOENT')) {
    return 'Update-configuratie (app-update.yml) ontbreekt in deze installatie. Download de nieuwste versie via GitHub.';
  }
  return message;
};

const checkViaGitHub = async () => {
  const response = await fetch(LATEST_RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `claude-ui/${app.getVersion()}` },
  });
  if (!response.ok) {
    throw new Error(`GitHub antwoordde met status ${response.status}`);
  }
  const data = (await response.json()) as { tag_name?: string };
  const version = data.tag_name?.replace(/^v/, '') ?? '';
  if (version && isNewerVersion(version, app.getVersion())) {
    publish({ status: 'available', version });
  } else {
    publish({ status: 'none' });
  }
};

export type UpdateState =
  | { status: 'idle' | 'checking' | 'none' | 'ready' | 'dev' }
  | { status: 'available'; version: string }
  | { status: 'downloading'; percent: number }
  | { status: 'error'; message: string };

let state: UpdateState = { status: app.isPackaged ? 'idle' : 'dev' };

const publish = (next: UpdateState) => {
  state = next;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('update-state', state);
  }
};

// macOS-updates vragen een ondertekende app; die hebben we niet, dus daar openen we de downloadpagina.
const canInstallInApp = process.platform !== 'darwin';

let downloadedFile: string | null = null;

// Electron draait op Linux met no_new_privs, waardoor pkexec (setuid) vanuit de app faalt met exit 127.
// Daarom installeren we de .deb vanuit een los systemd-proces (zonder die vlag) en starten daarna de app opnieuw.
const installDebOutsideApp = (file: string) => {
  spawn('systemd-run', ['--user', '--collect', '--quiet', '/bin/sh', '-c', 'pkexec dpkg -i "$0"; exec "$1"', file, process.execPath], {
    detached: true,
    stdio: 'ignore',
  }).unref();
  app.quit();
};

const check = async () => {
  if (!app.isPackaged) {
    return;
  }
  publish({ status: 'checking' });
  try {
    if (!canInstallInApp) {
      await checkViaGitHub();
    } else {
      await autoUpdater.checkForUpdates();
    }
  } catch (error) {
    publish({ status: 'error', message: formatUpdateError(error) });
  }
};

export const setupUpdates = () => {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('update-available', (info) => publish({ status: 'available', version: info.version }));
  autoUpdater.on('update-not-available', () => publish({ status: 'none' }));
  autoUpdater.on('download-progress', (progress) => publish({ status: 'downloading', percent: Math.round(progress.percent) }));
  autoUpdater.on('update-downloaded', (event) => {
    downloadedFile = event.downloadedFile;
    publish({ status: 'ready' });
  });
  autoUpdater.on('error', (error) => publish({ status: 'error', message: formatUpdateError(error) }));

  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.handle('update-state', () => state);
  ipcMain.handle('update-check', check);
  ipcMain.handle('update-install', async () => {
    if (!canInstallInApp) {
      await shell.openExternal(RELEASES_URL);
      return;
    }
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      publish({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  });
  ipcMain.handle('update-restart', () =>
    process.platform === 'linux' && !process.env.APPIMAGE && downloadedFile?.endsWith('.deb')
      ? installDebOutsideApp(downloadedFile)
      : autoUpdater.quitAndInstall(),
  );

  // Stil controleren kort na het opstarten en daarna elk kwartier; de gebruiker beslist zelf over installeren.
  // Staat er al een update klaar of loopt de download, dan niet opnieuw zoeken (dat zou de knop terugzetten).
  if (app.isPackaged) {
    const quietCheck = () => {
      if (state.status !== 'available' && state.status !== 'downloading' && state.status !== 'ready') {
        void check();
      }
    };
    setTimeout(quietCheck, 10_000);
    setInterval(quietCheck, 15 * 60_000);
  }
};
