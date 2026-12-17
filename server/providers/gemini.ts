import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ChatItem } from '../../shared/protocol.js';
import type { RawProviderSession } from './antigravity.js';
import {
  cleanTitle,
  ExternalSession,
  extractPromptParts,
  LIMIT_PATTERN,
  promptWithAttachments,
  type ExternalHistory,
  type ExternalResult,
  type ExternalRun,
  type Send,
  type TurnRecord,
} from './external.js';
import { countGeminiCall } from './limits.js';

// De CLI start bij ontbrekende of verlopen inlog zelf Google-OAuth (en opent de browser): dan direct stoppen.
const AUTH = /Code Assist login required|Waiting for authentication|FatalAuthenticationError|accounts\.google\.com|Please set an Auth method/i;

type GeminiJson = {
  response?: string;
  error?: { type?: string; message?: string };
  stats?: { models?: Record<string, { tokens?: { prompt?: number; candidates?: number; cached?: number } }> };
};

const approvalMode = (mode: ExternalRun['mode']) => (mode === 'acceptEdits' ? 'auto_edit' : mode === 'auto' || mode === 'bypassPermissions' || mode === 'dontAsk' ? 'yolo' : 'default');

const storedGeminiDir = () => path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'claude-ui', 'gemini-sessions');

type StoredGeminiSession = {
  id: string;
  cwd: string;
  model: string;
  lastModified: number;
  items: ChatItem[];
  turns: TurnRecord[];
};

const readStored = async (id: string): Promise<StoredGeminiSession | null> =>
  readFile(path.join(storedGeminiDir(), `${id}.json`), 'utf8')
    .then((raw) => JSON.parse(raw) as StoredGeminiSession)
    .catch(() => null);

const writeStored = async (data: StoredGeminiSession) => {
  const dir = storedGeminiDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${data.id}.json`), JSON.stringify(data, null, 2));
};

/**
 * Gemini CLI (0.10): per beurt één `gemini -o json`-aanroep. De CLI streamt niet en kent geen sessies, dus het antwoord
 * komt in één keer en de gespreksgeschiedenis zit in de prompt (door de Conversation meegegeven) en op schijf voor de zijbalk.
 */
export class GeminiSession extends ExternalSession {
  private sessionId: string;

  constructor(send: Send, initialSessionId: string | null = null) {
    super(send);
    this.sessionId = initialSessionId ?? randomUUID();
  }

  get id() {
    return this.sessionId;
  }

  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
    this.send({
      type: 'init',
      sessionId: `gemini:${this.sessionId}`,
      model: `gemini:${run.model}`,
      cwd: run.cwd,
      permissionMode: run.mode ?? 'default',
      apiKeySource: 'none',
    });

    const result = await this.exec('gemini', ['-m', run.model, '-o', 'json', '--approval-mode', approvalMode(run.mode)], {
      cwd: run.cwd,
      prompt: await promptWithAttachments(run.prompt, run.attachments),
      authPattern: AUTH,
      env: { NO_BROWSER: 'true' },
    });

    if (this.interrupted) {
      return { ok: false, kind: 'interrupted', message: 'Gestopt', output: false };
    }
    if (result.missing) {
      return { ok: false, kind: 'error', message: '`gemini` niet gevonden', output: false };
    }
    if (result.auth) {
      return { ok: false, kind: 'auth', message: 'Gemini is niet ingelogd: start `gemini` in een terminal en log in', output: false };
    }
    // Voor de JSON kunnen regels als "Loaded cached credentials." staan.
    const start = result.stdout.indexOf('{');
    let parsed: GeminiJson | null = null;
    try {
      parsed = start >= 0 ? (JSON.parse(result.stdout.slice(start)) as GeminiJson) : null;
    } catch {
      parsed = null;
    }
    const message = parsed?.error?.message ?? result.stderr.trim().split('\n').slice(-3).join('\n');
    if (result.code !== 0 || parsed?.error) {
      return { ok: false, kind: LIMIT_PATTERN.test(message) ? 'limit' : 'error', message: message || `Gemini stopte met code ${result.code}`, output: false };
    }
    await countGeminiCall();
    const responseText = parsed?.response ?? result.stdout.trim();
    const id = `gemini-${started}`;
    this.send({ type: 'text_start', id });
    this.send({ type: 'text_delta', id, text: responseText });
    this.send({ type: 'text_end', id });
    const tokens = Object.values(parsed?.stats?.models ?? {}).map((m) => m.tokens ?? {});
    const sum = (key: 'prompt' | 'candidates' | 'cached') => tokens.reduce((total, t) => total + (t[key] ?? 0), 0);
    const totalTokens = sum('prompt') + sum('candidates');
    if (totalTokens > 0) {
      this.send({
        type: 'context',
        percentage: Math.min(100, Math.round((totalTokens / 1_000_000) * 100)),
        totalTokens,
        maxTokens: 1_000_000,
      });
    }
    this.send({
      type: 'result',
      costUsd: 0,
      usage: { input: Math.max(0, sum('prompt') - sum('cached')), output: sum('candidates'), cacheRead: sum('cached'), cacheCreation: 0 },
      durationMs: Date.now() - started,
      isError: false,
    });

    const prev = await readStored(this.sessionId);
    const userParts = extractPromptParts(run.prompt);
    const nextItems: ChatItem[] = [
      ...(prev?.items ?? []),
      { kind: 'user', id: `gem-u-${started}`, text: userParts.text, attachments: userParts.attachments },
      { kind: 'assistant', id, text: responseText, streaming: false },
    ];
    const nextTurns: TurnRecord[] = [
      ...(prev?.turns ?? []),
      ...(userParts.text ? [{ role: 'user' as const, provider: 'gemini' as const, text: userParts.text }] : []),
      ...(responseText ? [{ role: 'assistant' as const, provider: 'gemini' as const, text: responseText }] : []),
    ];
    await writeStored({
      id: this.sessionId,
      cwd: prev?.cwd ?? run.cwd,
      model: `gemini:${run.model}`,
      lastModified: Date.now(),
      items: nextItems,
      turns: nextTurns,
    });
    return { ok: true };
  }
}

type CliGeminiChat = {
  sessionId?: string;
  projectHash?: string;
  lastUpdated?: string;
  messages?: { id?: string; type?: string; content?: unknown }[];
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const findCliChatMaps = async (knownDirs: string[]) => {
  const hashToDir = new Map<string, string>();
  for (const dir of knownDirs) {
    hashToDir.set(sha256(dir), dir);
  }
  const projectsJson = await readFile(path.join(homedir(), '.gemini', 'projects.json'), 'utf8')
    .then((raw) => (JSON.parse(raw) as { projects?: Record<string, string> }).projects ?? {})
    .catch(() => ({} as Record<string, string>));
  for (const [dir, alias] of Object.entries(projectsJson)) {
    hashToDir.set(alias, dir);
    hashToDir.set(sha256(dir), dir);
  }
  return hashToDir;
};

export const listGeminiSessions = async (knownDirs: string[]): Promise<RawProviderSession[]> => {
  const storedFiles = await readdir(storedGeminiDir()).catch(() => []);
  const stored = await Promise.all(
    storedFiles
      .filter((f) => f.endsWith('.json'))
      .map(async (f) => {
        const data = await readStored(f.slice(0, -5));
        if (!data) return null;
        const firstUser = data.items.find((i) => i.kind === 'user');
        const title = firstUser?.kind === 'user' ? cleanTitle(firstUser.text) || firstUser.attachments.join(', ') : '';
        return title ? { sessionId: `gemini:${data.id}`, title, lastModified: data.lastModified, cwd: data.cwd } : null;
      }),
  );

  const hashToDir = await findCliChatMaps(knownDirs);
  const tmpRoot = path.join(homedir(), '.gemini', 'tmp');
  const tmpFolders = await readdir(tmpRoot, { withFileTypes: true }).catch(() => []);
  const cliSessions: (RawProviderSession | null)[] = [];

  for (const folder of tmpFolders) {
    if (!folder.isDirectory()) continue;
    const cwd = hashToDir.get(folder.name);
    if (!cwd) continue;
    const chatsDir = path.join(tmpRoot, folder.name, 'chats');
    const chatFiles = await readdir(chatsDir).catch(() => []);
    for (const file of chatFiles) {
      if (!file.startsWith('session-') || !file.endsWith('.json')) continue;
      const fullPath = path.join(chatsDir, file);
      const [raw, st] = await Promise.all([readFile(fullPath, 'utf8').catch(() => ''), stat(fullPath).catch(() => null)]);
      if (!raw || !st) continue;
      try {
        const parsed = JSON.parse(raw) as CliGeminiChat;
        const firstUser = (parsed.messages ?? []).find((m) => m.type === 'user' && typeof m.content === 'string');
        const title = firstUser ? cleanTitle(String(firstUser.content)) : '';
        if (parsed.sessionId && title && title.toLowerCase() !== 'clear') {
          const updated = parsed.lastUpdated ? Date.parse(parsed.lastUpdated) : NaN;
          cliSessions.push({
            sessionId: `gemini:cli:${folder.name}:${file}`,
            title,
            lastModified: Number.isFinite(updated) ? updated : st.mtimeMs,
            cwd,
          });
        }
      } catch {
        // negeer
      }
    }
  }

  return [...stored, ...cliSessions].filter((s): s is RawProviderSession => Boolean(s));
};

export const loadGeminiHistory = async (rawId: string): Promise<ExternalHistory> => {
  if (rawId.startsWith('cli:')) {
    const [, folder, ...fileParts] = rawId.split(':');
    const file = fileParts.join(':');
    const fullPath = path.join(homedir(), '.gemini', 'tmp', folder, 'chats', file);
    const raw = await readFile(fullPath, 'utf8').catch(() => '');
    if (!raw) return { items: [], turns: [] };
    try {
      const parsed = JSON.parse(raw) as CliGeminiChat;
      const items: ChatItem[] = [];
      const turns: TurnRecord[] = [];
      let idx = 0;
      for (const msg of parsed.messages ?? []) {
        const content = typeof msg.content === 'string' ? msg.content.trim() : '';
        if (!content) continue;
        if (msg.type === 'user') {
          const clean = content.replace(/\n--- Content from referenced files ---[\s\S]*$/, '').trim();
          items.push({ kind: 'user', id: msg.id ?? `gem-u-${++idx}`, text: clean || content, attachments: [] });
          turns.push({ role: 'user', provider: 'gemini', text: clean || content });
        } else if (msg.type === 'gemini' || msg.type === 'model' || msg.type === 'assistant') {
          items.push({ kind: 'assistant', id: msg.id ?? `gem-a-${++idx}`, text: content, streaming: false });
          turns.push({ role: 'assistant', provider: 'gemini', text: content });
        }
      }
      return { items, turns, model: 'gemini:gemini-2.5-flash' };
    } catch {
      return { items: [], turns: [] };
    }
  }
  const stored = await readStored(rawId);
  if (!stored) {
    return { items: [], turns: [] };
  }
  return { items: stored.items, turns: stored.turns, model: stored.model };
};
