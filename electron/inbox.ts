import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { BrowserWindow, ipcMain, Notification } from 'electron';
import { ownId, readJson, safetyCode, setPeersDir, setTrusted, writeJson, type OpenedMessage, type Peer } from './peers.js';
import { artifactId, DEFAULT_LINK, Relay, sendByName, STATUS_TEXT, type RelayStatus } from './relay.js';

export type InboxItem = { id: string; ts: number; from: string; trust: Peer['trust']; body: string; read: boolean };
type Settings = { enabled: boolean; link: string };

const MAX_MESSAGES = 300;

let relay: Relay | null = null;
let peers: Peer[] = [];
let items: InboxItem[] = [];
let loginWanted = false;
let mainWindow: () => BrowserWindow | null = () => null;
let preload = '';
let icon = '';
// Verwijzing vasthouden, anders ruimt de garbage collector de melding op voordat je erop klikt.
const notifications = new Set<Notification>();

const settings = (): Settings => {
  const saved = readJson<Partial<Settings>>('postvak.json', {});
  return { enabled: Boolean(saved.enabled), link: typeof saved.link === 'string' ? saved.link : '' };
};
const link = () => settings().link || DEFAULT_LINK;

const state = () => ({
  enabled: relay !== null,
  status: relay?.status ?? ('off' as RelayStatus),
  statusText: STATUS_TEXT[relay?.status ?? 'off'],
  link: settings().link,
  defaultLink: DEFAULT_LINK,
  peers: peers.map(({ id, account, host, trust }) => ({ id, account, host, trust })),
  items,
});

const changed = () => mainWindow()?.webContents.send('inbox-changed', state());

const saveItems = () => {
  items = items.slice(-MAX_MESSAGES);
  writeJson('inbox.json', items);
  changed();
};

const onMessage = (message: OpenedMessage) => {
  const item: InboxItem = { id: randomBytes(6).toString('hex'), ts: message.sent, from: message.from || 'Collega', trust: message.trust, body: message.text, read: false };
  items = [...items, item];
  saveItems();
  let title = `${item.from}: bericht`;
  if (item.trust !== 'verified') {
    title += ' (niet geverifieerd)';
  }
  if (Date.now() / 1000 - message.sent > 3600) {
    title += ` van ${new Date(message.sent * 1000).toLocaleString('nl-NL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
  }
  const note = new Notification({ title, body: message.text.slice(0, 300), icon });
  notifications.add(note);
  note.on('click', () => {
    const win = mainWindow();
    if (win && !win.isDestroyed()) {
      win.isMinimized() && win.restore();
      win.show();
      win.focus();
      win.webContents.send('inbox-open', item.id);
    }
  });
  note.on('close', () => notifications.delete(note));
  note.show();
};

const onStatus = (status: RelayStatus) => {
  if (status === 'login' && loginWanted) {
    loginWanted = false;
    relay?.showLogin();
  } else if (status === 'ready') {
    loginWanted = false;
  }
  changed();
};

const startRelay = () => {
  if (!artifactId(link())) {
    return;
  }
  relay = new Relay(link(), ownId(), preload, {
    onPeers: (found) => {
      peers = found;
      changed();
    },
    onMessage,
    onStatus,
  });
  relay.start();
};

const setEnabled = (on: boolean, newLink?: string) => {
  const current = settings();
  writeJson('postvak.json', { enabled: on, link: newLink === undefined ? current.link : newLink === DEFAULT_LINK ? '' : newLink.trim() });
  if (relay) {
    const old = relay;
    relay = null;
    old.mute();
    old.stop(true);
  }
  peers = [];
  loginWanted = on;
  if (on) {
    startRelay();
  }
  changed();
};

export const setupInbox = (options: { dir: string; preload: string; icon: string; mainWindow: () => BrowserWindow | null }) => {
  setPeersDir(options.dir);
  preload = options.preload;
  icon = options.icon;
  mainWindow = options.mainWindow;
  const saved = readJson<unknown>('inbox.json', []);
  items = Array.isArray(saved) ? saved.filter((i): i is InboxItem => Boolean(i) && typeof i === 'object' && typeof i.id === 'string') : [];

  ipcMain.handle('inbox-state', () => state());
  ipcMain.handle('inbox-set-enabled', (_event, on: boolean, newLink?: string) => {
    if (newLink && !artifactId(newLink)) {
      return 'Dit is geen link van een artifact op claude.ai';
    }
    setEnabled(Boolean(on), newLink);
    return null;
  });
  ipcMain.handle('inbox-login', () => relay?.showLogin());
  ipcMain.handle('inbox-retry', () => relay?.retry());
  ipcMain.handle('inbox-mark', (_event, ids: string[], read: boolean) => {
    items = items.map((i) => (ids.includes(i.id) ? { ...i, read } : i));
    saveItems();
  });
  ipcMain.handle('inbox-delete', (_event, ids: string[]) => {
    items = items.filter((i) => !ids.includes(i.id));
    saveItems();
  });
  ipcMain.handle('inbox-safety-code', (_event, peerId: string) => {
    const peer = peers.find((p) => p.id === peerId);
    return peer ? safetyCode(peer.key) : null;
  });
  ipcMain.handle('inbox-trust', (_event, peerId: string, verified: boolean) => {
    const peer = peers.find((p) => p.id === peerId);
    if (peer) {
      setTrusted(peer.id, peer.key, peer.account, Boolean(verified));
      relay?.recheck();
    }
  });
  ipcMain.handle('inbox-send', (_event, to: string, message: string) => sendByName(relay, peers, String(to ?? ''), String(message ?? '')));

  if (settings().enabled) {
    startRelay();
  }
};

export const stopInbox = () => {
  relay?.stop();
  relay = null;
};

export const inboxDir = (userData: string) => path.join(userData, 'postvak');
