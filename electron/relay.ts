// Het postvak (een gedeeld artifact) in een verborgen venster: het doorgeefluik naar
// de database met sleutels en versleutelde berichten. De pagina wordt niet vertrouwd. Opdrachten gaan als antwoord op
// `next`, omdat de pagina in een afgeschermd frame draait.
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { findPeers, MAX_TEXT, openMessage, publicHex, readPeers, seal, trust, type OpenedMessage, type Peer } from './peers.js';

export type RelayStatus = 'off' | 'connecting' | 'login' | 'ready' | 'denied' | 'error';

export const BASE = 'https://claude.ai';
export const DEFAULT_LINK = 'https://claude.ai/artifact/P4aSU8HNLWjFqPp2yLkoVz';
const LINK = /^https:\/\/claude\.ai\/(?:code\/)?artifact\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9A-Za-z]{20,24})(?:[/?#].*)?$/;
const CHANNEL = 'postvak-relay';
const PARTITION = 'persist:claude-ai';
const CHECK_MS = 2000;
const START_CHECKS = 45;
const RETRY_S = [15, 60, 300];
const MAX_MISSED = 3;
const SEND_TIMEOUT_S = 12;
const TIDY_S = 6 * 3600;
const POLL_S = 30;
const MAX_PENDING = 200;
// Zonder sessie toont claude.ai op hetzelfde adres een inlogscherm, met een link naar /login (in elke taal).
const LOGIN_JS = "location.pathname.startsWith('/login') || !!document.querySelector('a[href*=\"/login?\"]')";

export const artifactId = (link: string) => LINK.exec(link.trim())?.[1] ?? null;

// Eén handler voor alle relays: bij het wisselen van postvak haalt de oude nog zijn sleutel weg terwijl de nieuwe draait.
const relays = new Set<Relay>();
let handlerSet = false;
const listen = () => {
  if (!handlerSet) {
    handlerSet = true;
    ipcMain.handle(CHANNEL, (event, raw: string) => {
      for (const relay of relays) {
        if (relay.owns(event)) {
          return relay.onCall(raw);
        }
      }
      return '{}';
    });
  }
};

type Command = { cmd: string; id: string; to?: string; box?: string };
type Waiting = { done: (error: string | null) => void; timer: ReturnType<typeof setTimeout> };

export class Relay {
  status: RelayStatus = 'off';
  private readonly artifact: string;
  private win: BrowserWindow | null = null;
  private loginShown = false;
  private people: unknown[] = [];
  private known = new Map<string, Peer>();
  private pending: Record<string, unknown>[] = [];
  private queue: Command[] = [];
  private reply: ((command: Command) => void) | null = null;
  private readonly waiting = new Map<string, Waiting>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private intervals: ReturnType<typeof setInterval>[] = [];
  private attempt = 0;
  private missed = 0;
  private checks = 0;
  private logins = 0;
  private loadId = 0;

  constructor(
    link: string,
    private readonly ownId: string,
    private readonly preload: string,
    private handlers: {
      onPeers: (peers: Peer[]) => void;
      onMessage: (message: OpenedMessage) => void;
      onStatus: (status: RelayStatus) => void;
    },
  ) {
    this.artifact = artifactId(link) ?? '';
  }

  get url() {
    return `${BASE}/artifact/${this.artifact}`;
  }

  start() {
    this.win = new BrowserWindow({
      show: false,
      width: 560,
      height: 760,
      title: 'Inloggen bij claude.ai',
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        preload: this.preload,
        // Het artifact draait in een iframe.
        nodeIntegrationInSubFrames: true,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const contents = this.win.webContents;
    relays.add(this);
    listen();
    contents.setWindowOpenHandler(({ url }) =>
      url.startsWith('https://') ? { action: 'allow', overrideBrowserWindowOptions: { parent: this.win ?? undefined, autoHideMenuBar: true } } : { action: 'deny' },
    );
    contents.on('did-navigate', (_event, url) => this.onNavigate(url));
    contents.on('render-process-gone', () => this.lost('het webproces stopte'));
    this.win.on('close', (event) => {
      if (this.win) {
        event.preventDefault();
        this.closeLogin();
      }
    });
    this.intervals.push(setInterval(() => this.ask('tidy'), TIDY_S * 1000));
    this.intervals.push(setInterval(() => this.ask('poll'), POLL_S * 1000));
    this.load();
  }

  /** `leave`: eerst de eigen sleutel uit het artifact halen. */
  stop(leave = false) {
    if (leave && this.status === 'ready') {
      this.command({ cmd: 'leave', id: randomBytes(6).toString('hex') }, () => this.stop());
      return;
    }
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.intervals.forEach(clearInterval);
    this.intervals = [];
    for (const { done, timer } of this.waiting.values()) {
      clearTimeout(timer);
      done('de verbinding is gestopt');
    }
    this.waiting.clear();
    relays.delete(this);
    const win = this.win;
    this.win = null;
    this.reply = null;
    win?.destroy();
    this.setStatus('off');
  }

  mute() {
    this.handlers = { onPeers: () => undefined, onMessage: () => undefined, onStatus: () => undefined };
  }

  retry() {
    this.attempt = 0;
    this.load();
  }

  private later(ms: number, work: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      work();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  private setStatus(status: RelayStatus) {
    if (status !== this.status) {
      this.status = status;
      this.handlers.onStatus(status);
    }
  }

  private load(url?: string) {
    if (!this.win) {
      return;
    }
    this.reply = null;
    this.queue = this.queue.filter((c) => c.id);
    this.checks = this.logins = this.missed = 0;
    this.setStatus('connecting');
    void this.win.loadURL(url ?? this.url).catch(() => undefined);
    this.watchStart();
  }

  private watchStart() {
    const load = ++this.loadId;
    const active = () => this.win && load === this.loadId && (this.status === 'connecting' || this.status === 'login');
    const check = async () => {
      if (!active() || !this.win) {
        return;
      }
      this.checks += 1;
      if (this.status === 'connecting' && this.checks > START_CHECKS && !this.loginShown) {
        this.lost('de pagina meldt zich niet');
        return;
      }
      const contents = this.win.webContents;
      const login = await contents.executeJavaScript(LOGIN_JS, false).then(Boolean, () => false);
      if (!active()) {
        return;
      }
      this.logins = login ? this.logins + 1 : 0;
      const url = contents.getURL();
      if (this.logins >= 2) {
        this.setStatus('login');
      } else if (this.status === 'login' && !login && url.startsWith(`${BASE}/`) && !contents.isLoading()) {
        if (url.includes('/artifact/')) {
          this.checks = 0;
          this.setStatus('connecting');
        } else if ([`${BASE}/`, `${BASE}/new`].includes(url.split('?')[0])) {
          this.closeLogin();
          this.load();
          return;
        }
      }
      this.later(CHECK_MS, () => void check());
    };
    this.later(CHECK_MS, () => void check());
  }

  private lost(why: string) {
    if (!this.win || this.status === 'error') {
      return;
    }
    console.error(`Postvak: ${why}`);
    this.reply = null;
    this.setStatus('error');
    const delay = RETRY_S[Math.min(this.attempt, RETRY_S.length - 1)];
    this.attempt += 1;
    this.later(delay * 1000, () => this.status === 'error' && this.load());
  }

  showLogin() {
    if (!this.win) {
      return;
    }
    if (!this.loginShown) {
      this.loginShown = true;
      this.load(`${BASE}/login?returnTo=%2Fartifact%2F${this.artifact}`);
    }
    this.win.show();
    this.win.focus();
  }

  private onNavigate(url: string) {
    if (this.loginShown && url.startsWith(`${BASE}/artifact/`)) {
      this.closeLogin();
    }
  }

  closeLogin() {
    this.loginShown = false;
    this.win?.hide();
  }

  owns(event: IpcMainInvokeEvent) {
    return Boolean(this.win) && event.sender === this.win?.webContents;
  }

  onCall(raw: string): Promise<string> | string {
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(String(raw));
    } catch {
      return '{}';
    }
    const kind = String(data.type ?? '');
    if (kind === 'next') {
      return new Promise<string>((resolve) => {
        this.reply = (command) => resolve(JSON.stringify(command));
        this.flush();
      });
    }
    let answer: Record<string, unknown> = {};
    if (kind === 'hello') {
      answer = { id: this.ownId, key: publicHex(), host: os.hostname().split('.')[0] };
    } else if (kind === 'registered') {
      this.attempt = 0;
      this.setStatus('ready');
      this.closeLogin();
    } else if (kind === 'keys') {
      this.people = Array.isArray(data.people) ? data.people : [];
      this.recheck();
    } else if (kind === 'messages') {
      const messages = (Array.isArray(data.messages) ? data.messages : []).filter(
        (m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object' && !Array.isArray(m),
      );
      this.pending = [...this.pending, ...messages].slice(-MAX_PENDING);
      this.deliver();
    } else if (kind === 'done') {
      const waiting = this.waiting.get(String(data.id ?? ''));
      if (waiting) {
        this.waiting.delete(String(data.id));
        clearTimeout(waiting.timer);
        waiting.done(data.error ? String(data.error) : null);
      } else if (data.error) {
        this.lost(String(data.error));
      }
    } else if (kind === 'denied') {
      this.setStatus('denied');
      this.closeLogin();
    } else if (kind === 'lost') {
      this.lost(String(data.error));
    }
    return JSON.stringify(answer);
  }

  recheck() {
    let found: Peer[] = [];
    try {
      found = readPeers(this.people, this.ownId);
    } catch {
      // de inhoud komt van anderen
    }
    this.known = new Map(found.map((p) => [p.id, p]));
    this.handlers.onPeers(found);
    this.deliver();
  }

  private deliver() {
    const waiting: Record<string, unknown>[] = [];
    for (const message of this.pending) {
      const peer = this.known.get(String(message.from ?? ''));
      if (!peer || peer.trust === 'changed' || peer.uid !== message.uid) {
        waiting.push(message); // de sleutel kan nog komen of later vertrouwd worden
        continue;
      }
      const opened = openMessage(message, peer, this.ownId);
      if (opened) {
        this.handlers.onMessage(opened);
      }
    }
    this.pending = waiting;
  }

  private flush() {
    if (this.reply && this.queue.length) {
      const reply = this.reply;
      this.reply = null;
      reply(this.queue.shift() as Command);
    }
  }

  private command(command: Command, done?: (error: string | null) => void) {
    if (done) {
      const timer = this.later(SEND_TIMEOUT_S * 1000, () => {
        this.waiting.delete(command.id);
        this.queue = this.queue.filter((c) => c !== command);
        done('geen antwoord van het postvak');
      });
      this.waiting.set(command.id, { done, timer });
    }
    this.queue.push(command);
    this.flush();
  }

  private ask(cmd: 'poll' | 'tidy') {
    if (this.status !== 'ready') {
      return;
    }
    if (!this.queue.some((c) => c.cmd === cmd && !c.id)) {
      this.missed = 0;
      this.command({ cmd, id: '' });
    } else if (cmd === 'poll') {
      this.missed += 1;
      if (this.missed >= MAX_MISSED) {
        this.lost('de pagina reageert niet meer');
      }
    }
  }

  send(peer: Peer, text: string): Promise<string | null> {
    if (this.status !== 'ready') {
      return Promise.resolve(`het postvak is niet verbonden (${STATUS_TEXT[this.status].toLowerCase()})`);
    }
    if (text.length > MAX_TEXT) {
      return Promise.resolve(`het bericht is langer dan ${MAX_TEXT} tekens`);
    }
    if (trust(peer.id, peer.key) === 'changed') {
      return Promise.resolve('de sleutel van deze collega is veranderd; controleer hem eerst in de Inbox');
    }
    return new Promise((resolve) =>
      this.command({ cmd: 'send', id: randomBytes(6).toString('hex'), to: peer.id, box: seal(peer, text, this.ownId) }, resolve),
    );
  }
}

export const STATUS_TEXT: Record<RelayStatus, string> = {
  off: 'Uit',
  connecting: 'Verbinden…',
  login: 'Niet ingelogd bij claude.ai',
  ready: 'Verbonden',
  denied: 'Geen schrijfrechten: vraag de eigenaar om de rol Contributor',
  error: 'Geen verbinding; ik probeer het zo opnieuw',
};

export const sendByName = async (relay: Relay | null, peers: Peer[], to: string, message: string) => {
  if (!relay) {
    return { ok: false, text: 'Niet verstuurd: zet in de Inbox het ontvangen van berichten aan.' };
  }
  const matches = findPeers(peers, to);
  if (!matches.length) {
    const names = [...new Set(peers.map((p) => p.account))].sort().join(', ') || 'niemand';
    return { ok: false, text: `Niet verstuurd: geen collega '${to}' gevonden. Wel: ${names}.` };
  }
  if (new Set(matches.map((p) => p.uid)).size > 1) {
    return { ok: false, text: `Niet verstuurd: meerdere collega's passen: ${matches.map((p) => p.account).join(', ')}.` };
  }
  const account = matches[0].account;
  const results = await Promise.all(matches.map((peer) => relay.send(peer, message)));
  if (!results.includes(null)) {
    return { ok: false, text: `Niet verstuurd naar ${account}: ${results[0]}.` };
  }
  return { ok: true, text: `Klaargezet voor ${account}; het komt aan zodra de app van je collega draait.` };
};
