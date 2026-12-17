import { execFile, spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ChatItem, Effort, Question, ToolItem } from '../../shared/protocol.js';
import { saveAntigravityModels, savedAntigravityModels } from '../projects.js';
import { uploadsDir } from '../session.js';
import {
  cleanTitle,
  ExternalSession,
  extractPromptParts,
  LIMIT_PATTERN,
  loadImageDataUrls,
  promptWithAttachments,
  type ExternalHistory,
  type ExternalResult,
  type ExternalRun,
  type Send,
  type TurnRecord,
} from './external.js';

// Zonder inlog stopt `agy -p` met "authentication required" in plaats van een browser te openen.
const AUTH = /authentication required|not (logged|signed) in|agy login/i;
const DENIED = /permission|approval|approve|denied|not allowed|rejected|toestemming/i;

type Payload = {
  conversation_id?: string;
  state?: string;
  step_index?: number;
  step_type?: string;
  tool_name?: string;
  text_delta?: string;
  tool_info?: { name?: string; parameters?: unknown; output?: unknown; error?: { message?: string } | string | null };
  status?: string;
  response?: string;
  error?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; thinking_tokens?: number; cache_read_tokens?: number };
};

const asText = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value));
const str = (value: unknown) => (typeof value === 'string' ? value : value === numberOrBool(value) ? String(value) : '');
const numberOrBool = (v: unknown): v is number | boolean => typeof v === 'number' || typeof v === 'boolean';

const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh'];
const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;

/** Een event is `{"event":"step_update","step_update":{…}}`: de velden staan onder de naam van het event. */
const payloadOf = (event: Record<string, unknown>): Payload => {
  const nested = event[String(event.event)];
  return { ...event, ...(nested && typeof nested === 'object' ? nested : {}) } as Payload;
};

/** Effort zit in de modelnaam (claude-sonnet-5-5-medium): kies de variant die het dichtst bij de gewenste effort ligt. */
const slugFor = (model: string, effort: Effort | null) => {
  const variants = savedAntigravityModels()
    .map((m) => m.slug)
    .filter((slug) => slug.startsWith(`${model}-`) && EFFORT_SUFFIX.test(slug.slice(model.length)));
  if (variants.length === 0) {
    return model;
  }
  const rank = (slug: string) => EFFORT_ORDER.indexOf(slug.match(EFFORT_SUFFIX)![1] as Effort);
  const wanted = EFFORT_ORDER.indexOf(effort ?? 'medium');
  return variants.reduce((best, slug) => (Math.abs(rank(slug) - wanted) < Math.abs(rank(best) - wanted) ? slug : best));
};

const parseObject = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // geen geldige JSON
      }
    }
    return trimmed ? { value: trimmed } : {};
  }
  return {};
};

const parseArray = (value: unknown): unknown[] => {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

/** Vertaalt Antigravity-toolnamen en -argumenten naar hetzelfde formaat als Claude Code (diffs, iconen, samenvattingen en poppetje). */
export const mapAntigravityTool = (rawName: string, rawParams: unknown): { name: string; input: Record<string, unknown> } => {
  const args = parseObject(rawParams);
  switch (rawName) {
    case 'run_command':
      return {
        name: 'Bash',
        input: {
          command: str(args.CommandLine),
          ...(str(args.toolSummary) ? { description: str(args.toolSummary) } : {}),
        },
      };
    case 'read_file':
      return {
        name: 'Read',
        input: {
          file_path: str(args.Path),
          ...(args.StartLine !== undefined ? { offset: Number(args.StartLine) } : {}),
          ...(args.EndLine !== undefined ? { limit: Number(args.EndLine) } : {}),
        },
      };
    case 'edit_file': {
      const edits = parseArray(args.Edits);
      if (edits.length > 0) {
        return {
          name: 'MultiEdit',
          input: {
            file_path: str(args.Path),
            edits: edits.map((e) => {
              const item = parseObject(e);
              return { old_string: str(item.Target), new_string: str(item.Replacement) };
            }),
          },
        };
      }
      return {
        name: 'Edit',
        input: {
          file_path: str(args.Path),
          old_string: str(args.Target),
          new_string: str(args.Replacement),
        },
      };
    }
    case 'write_file':
      return {
        name: 'Write',
        input: {
          file_path: str(args.Path),
          content: str(args.Content),
        },
      };
    case 'search_web':
      return {
        name: 'WebSearch',
        input: {
          query: str(args.query),
          ...(str(args.domain) ? { domain: str(args.domain) } : {}),
        },
      };
    case 'call_mcp_tool':
      return {
        name: `mcp__${str(args.ServerName) || 'mcp'}__${str(args.ToolName) || 'tool'}`,
        input: parseObject(args.Arguments),
      };
    case 'list_resources':
    case 'read_resource':
      return {
        name: `mcp__${str(args.ServerName) || 'mcp'}__${rawName}`,
        input: args,
      };
    case 'update_steps': {
      const steps = parseArray(args.steps).map((s) => parseObject(s));
      const active = steps.find((s) => s.status === 'in_progress') ?? steps.find((s) => s.status === 'pending');
      const doneCount = steps.filter((s) => s.status === 'done').length;
      return {
        name: 'TodoWrite',
        input: {
          todos: steps,
          description: str(active?.title) || (steps.length > 0 ? `${doneCount}/${steps.length} stappen` : ''),
        },
      };
    }
    case 'invoke_subagent':
      return {
        name: 'Agent',
        input: {
          subagent_type: str(args.TypeName) || 'subagent',
          description: str(args.Role) || str(args.TypeName) || 'Subagent',
          prompt: str(args.Prompt),
        },
      };
    case 'ask_question': {
      const rawQuestions = parseArray(args.questions).map((q) => parseObject(q));
      const questions: Question[] = rawQuestions.map((q, idx) => ({
        header: `Vraag ${idx + 1}`,
        question: str(q.question),
        multiSelect: Boolean(q.is_multi_select),
        options: parseArray(q.options).map((o) => ({ label: String(o), description: '' })),
      }));
      return { name: 'AskUserQuestion', input: { questions } };
    }
    default:
      return { name: rawName, input: args };
  }
};

export const cleanAntigravityOutput = (raw: string) =>
  raw
    .replace(/\r\n/g, '\n')
    .replace(/^Created At: [^\n]+\n(?:Completed At: [^\n]+\n)?(?:Command exited with code \d+\.\n\n(?:Command output:\n)?)?/, '');

const maxContextFor = (model: string) => (/claude|sonnet|haiku|opus/i.test(model) ? 200_000 : 1_000_000);

/**
 * Antigravity CLI (`agy -p --output-format stream-json`, NDJSON):
 * tool-aanroepen en tekst (text_delta) worden live getoond; het eind-event `result` is de bron voor status en gebruik, en voor
 * de tekst als er niets gestreamd was. Het gesprek gaat voort met `--conversation <id>`.
 */
export class AntigravitySession extends ExternalSession {
  private conversationId: string | null;

  constructor(send: Send, initialConversationId: string | null = null) {
    super(send);
    this.conversationId = initialConversationId;
  }

  get id() {
    return this.conversationId;
  }

  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
    let output = false;
    let emittedInit = false;
    let final: Payload | null = null;
    const startedTools = new Set<string>();
    const streamedText = new Set<string>();

    const emitInit = (convId: string) => {
      if (emittedInit) {
        return;
      }
      emittedInit = true;
      this.send({
        type: 'init',
        sessionId: `antigravity:${convId}`,
        model: `antigravity:${run.model}`,
        cwd: run.cwd,
        permissionMode: run.mode ?? 'default',
        apiKeySource: 'none',
      });
    };

    if (this.conversationId) {
      emitInit(this.conversationId);
    }

    const handle = (event: Record<string, unknown>) => {
      const kind = String(event.event ?? event.type ?? '');
      const p = payloadOf(event);
      if (p.conversation_id) {
        this.conversationId = p.conversation_id;
        emitInit(p.conversation_id);
      }
      if (kind === 'result') {
        final = p;
      } else if (kind === 'step_update' && p.step_type === 'agent_response') {
        // text_delta bevat steeds alleen het nieuwe stukje.
        const id = `${p.conversation_id ?? 'agy'}:${p.step_index ?? 0}`;
        if (!streamedText.has(id) && p.text_delta?.trim()) {
          streamedText.add(id);
          output = true;
          this.send({ type: 'text_start', id });
        }
        if (streamedText.has(id) && p.text_delta) {
          this.send({ type: 'text_delta', id, text: p.text_delta });
        }
        if (p.state === 'DONE' && streamedText.has(id)) {
          this.send({ type: 'text_end', id });
        }
      } else if (kind === 'step_update' && p.step_type === 'tool') {
        const id = `${p.conversation_id ?? 'agy'}:${p.step_index ?? startedTools.size}`;
        const rawName = p.tool_info?.name ?? p.tool_name ?? 'tool';
        const hasParams = p.tool_info?.parameters !== undefined;
        const mapped = mapAntigravityTool(rawName, p.tool_info?.parameters);
        if (!startedTools.has(id)) {
          if (!hasParams && p.state !== 'DONE') {
            this.send({ type: 'tool_preparing', name: mapped.name });
          } else {
            startedTools.add(id);
            output = true;
            this.send({ type: 'tool_start', id, name: mapped.name, input: mapped.input });
          }
        }
        if (p.state === 'DONE') {
          const error = p.tool_info?.error;
          const errText = typeof error === 'object' && error ? error.message : error;
          const out = cleanAntigravityOutput(asText(errText ?? p.tool_info?.output));
          this.send({ type: 'tool_end', id, output: out, isError: Boolean(error) });
        }
      }
    };

    // Headless (`-p`) kan agy niet om toestemming vragen: in `--mode auto` weigert hij MCP-tools en paden buiten de repo.
    const mode =
      run.mode === 'bypassPermissions' || run.mode === 'auto' || run.mode === 'dontAsk'
        ? ['--dangerously-skip-permissions']
        : run.mode === 'acceptEdits'
          ? ['--mode', 'accept-edits']
          : ['--mode', 'plan'];
    const prompt = await promptWithAttachments(run.prompt, run.attachments, true);
    const result = await this.exec(
      'agy',
      [
        '-p',
        prompt,
        '--output-format',
        'stream-json',
        '--print-timeout',
        '30m',
        '--model',
        slugFor(run.model, run.effort),
        ...mode,
        ...(run.attachments.length > 0 ? ['--add-dir', uploadsDir] : []),
        ...(this.conversationId ? ['--conversation', this.conversationId] : []),
      ],
      {
        cwd: run.cwd,
        prompt: '',
        authPattern: AUTH,
        // Headless kan agy niet om toestemming vragen: een geweigerde actie staat alleen op stderr en de beurt gaat stil door.
        onStderr: (text) => {
          for (const line of text.split('\n').filter((l) => DENIED.test(l))) {
            this.send({
              type: 'notice',
              message: `Antigravity mocht dit niet: ${line.trim()}. Buiten de projectmap, bij MCP-tools of bij gevoelige paden vraagt agy toestemming, en die kan de app niet geven. Kies "Auto" of "Alles toestaan" of doe deze stap zelf in een terminal.`,
            });
          }
        },
        onLine: (line) => {
          try {
            handle(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // geen JSON: negeren
          }
        },
      },
    );

    if (this.interrupted) {
      return { ok: false, kind: 'interrupted', message: 'Gestopt', output };
    }
    if (result.missing) {
      return { ok: false, kind: 'error', message: '`agy` niet gevonden', output };
    }
    if (result.auth) {
      return { ok: false, kind: 'auth', message: 'Antigravity is niet ingelogd: draai `agy login` in een terminal', output };
    }
    const end = final as Payload | null;
    const failed = result.code !== 0 || !end || (end.status !== undefined && end.status !== 'SUCCESS');
    if (failed) {
      const message = asText(end?.error) || result.stderr.trim().split('\n').slice(-3).join('\n') || `Antigravity stopte met code ${result.code}`;
      return { ok: false, kind: LIMIT_PATTERN.test(message) ? 'limit' : 'error', message, output };
    }
    if (streamedText.size === 0 && end.response?.trim()) {
      const id = `agy-${started}`;
      this.send({ type: 'text_start', id });
      this.send({ type: 'text_delta', id, text: end.response.trim() });
      this.send({ type: 'text_end', id });
    }
    const usage = end.usage ?? {};
    const totalTokens = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0) + (usage.output_tokens ?? 0);
    if (totalTokens > 0) {
      const maxTokens = maxContextFor(run.model);
      this.send({
        type: 'context',
        percentage: Math.min(100, Math.round((totalTokens / maxTokens) * 100)),
        totalTokens,
        maxTokens,
      });
    }
    this.send({
      type: 'result',
      costUsd: 0,
      usage: {
        input: usage.input_tokens ?? 0,
        output: (usage.output_tokens ?? 0) + (usage.thinking_tokens ?? 0),
        cacheRead: usage.cache_read_tokens ?? 0,
        cacheCreation: 0,
      },
      durationMs: Date.now() - started,
      isError: false,
    });
    return { ok: true };
  }
}

const agyHome = () => process.env.ANTIGRAVITY_CLI_HOME ?? path.join(homedir(), '.gemini', 'antigravity-cli');

type DbRow = {
  id: string;
  title: string;
  preview: string;
  lastModified: number;
  uris: string;
  hidden: boolean;
};

type SqliteModule = {
  DatabaseSync?: new (p: string, opts: { readOnly: boolean }) => {
    prepare: (sql: string) => { all: () => Record<string, unknown>[] };
    close: () => void;
  };
};

let sqliteModPromise: Promise<SqliteModule | null> | null = null;
const loadNodeSqlite = () => {
  if (!sqliteModPromise) {
    const spec = 'node:sqlite';
    sqliteModPromise = (import(spec) as Promise<SqliteModule>).catch(() => null);
  }
  return sqliteModPromise;
};

const parseAgyTime = (raw: string): number => {
  const iso = raw.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

let pyCache: { key: string; rows: DbRow[] } | null = null;

const readSummariesDb = async (dbPath: string): Promise<DbRow[] | null> => {
  if (!existsSync(dbPath)) {
    return null;
  }
  const sql = `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
    CASE WHEN killed != 0 OR nesting_depth > 0 OR parent_conversation_id != '' OR step_count <= 0 THEN 1 ELSE 0 END AS hidden
    FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 600`;

  const sqlite = await loadNodeSqlite();
  if (sqlite?.DatabaseSync) {
    try {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
        return db
          .prepare(sql)
          .all()
          .map((r) => ({
            id: String(r.conversation_id ?? ''),
            title: String(r.title ?? ''),
            preview: String(r.preview ?? ''),
            lastModified: parseAgyTime(String(r.last_modified_time ?? '')),
            uris: String(r.workspace_uris ?? '[]'),
            hidden: Boolean(r.hidden),
          }));
      } finally {
        db.close();
      }
    } catch {
      // val terug op python3
    }
  }

  const [dbStat, walStat] = await Promise.all([stat(dbPath).catch(() => null), stat(`${dbPath}-wal`).catch(() => null)]);
  const cacheKey = `${dbStat?.mtimeMs ?? 0}:${walStat?.mtimeMs ?? 0}`;
  if (pyCache?.key === cacheKey) {
    return pyCache.rows;
  }

  const rows = await new Promise<DbRow[] | null>((resolve) => {
    const script = [
      'import json, sqlite3, sys',
      'con = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)',
      `rows = con.execute(${JSON.stringify(sql)}).fetchall()`,
      'print(json.dumps([{"id": r[0], "title": r[1], "preview": r[2], "t": r[4], "uris": r[5], "hidden": bool(r[6])} for r in rows]))',
    ].join('; ');
    execFile('python3', ['-c', script, dbPath], { timeout: 4000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as { id: string; title: string; preview: string; t: string; uris: string; hidden: boolean }[];
        resolve(
          parsed.map((r) => ({
            id: r.id,
            title: r.title,
            preview: r.preview,
            lastModified: parseAgyTime(r.t),
            uris: r.uris,
            hidden: r.hidden,
          })),
        );
      } catch {
        resolve(null);
      }
    });
  });
  if (rows) {
    pyCache = { key: cacheKey, rows };
  }
  return rows;
};

const cwdFromUris = (urisJson: string): string => {
  try {
    const list = JSON.parse(urisJson) as unknown[];
    for (const item of list) {
      if (typeof item === 'string' && item.startsWith('file://')) {
        return fileURLToPath(item);
      }
    }
  } catch {
    // negeer
  }
  return '';
};

const transcriptPath = (rawId: string, full = true) => {
  const logs = path.join(agyHome(), 'brain', rawId, '.system_generated', 'logs');
  const preferred = path.join(logs, full ? 'transcript_full.jsonl' : 'transcript.jsonl');
  if (existsSync(preferred)) {
    return preferred;
  }
  const fallback = path.join(logs, 'transcript.jsonl');
  return existsSync(fallback) ? fallback : null;
};

const firstUserTitleCache = new Map<string, string>();

const firstUserTitleFromTranscript = async (rawId: string): Promise<string> => {
  const cached = firstUserTitleCache.get(rawId);
  if (cached !== undefined) {
    return cached;
  }
  const file = transcriptPath(rawId, true);
  if (!file) {
    return '';
  }
  const lines = createInterface({ input: createReadStream(file) });
  for await (const line of lines) {
    if (!line.includes('"USER_INPUT"')) {
      continue;
    }
    try {
      const entry = JSON.parse(line) as { type?: string; content?: string };
      if (entry.type === 'USER_INPUT' && entry.content) {
        lines.close();
        const title = cleanTitle(entry.content);
        firstUserTitleCache.set(rawId, title);
        return title;
      }
    } catch {
      // negeer
    }
  }
  return '';
};

export type RawProviderSession = {
  sessionId: string;
  title: string;
  lastModified: number;
  cwd: string;
};

/** Alle top-level Antigravity-gesprekken uit conversation_summaries.db en ~/.gemini/antigravity-cli/brain. */
export const listAntigravitySessions = async (): Promise<RawProviderSession[]> => {
  const base = agyHome();
  const dbRows = await readSummariesDb(path.join(base, 'conversation_summaries.db'));
  const hiddenIds = new Set((dbRows ?? []).filter((r) => r.hidden).map((r) => r.id));
  const byId = new Map<string, { title: string; preview: string; lastModified: number; cwd: string }>();

  for (const row of dbRows ?? []) {
    if (!row.hidden && row.id) {
      byId.set(row.id, {
        title: row.title.trim(),
        preview: row.preview,
        lastModified: row.lastModified,
        cwd: cwdFromUris(row.uris),
      });
    }
  }

  const brainDir = path.join(base, 'brain');
  const brainEntries = await readdir(brainDir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    brainEntries
      .filter((e) => e.isDirectory() && /^[0-9a-f-]{36}$/i.test(e.name) && !hiddenIds.has(e.name))
      .map(async (e) => {
        const logFile = path.join(brainDir, e.name, '.system_generated', 'logs', 'transcript.jsonl');
        const st = await stat(logFile).catch(() => null);
        if (!st) {
          return;
        }
        const existing = byId.get(e.name);
        if (existing) {
          if (st.mtimeMs > existing.lastModified) {
            existing.lastModified = st.mtimeMs;
          }
        } else {
          byId.set(e.name, { title: '', preview: '', lastModified: st.mtimeMs, cwd: '' });
        }
      }),
  );

  const results = await Promise.all(
    [...byId.entries()].map(async ([id, info]) => {
      const needsTranscriptTitle =
        !info.title && (!info.preview || /^\s*<(?:eerder-in-dit-gesprek|bijlage|bestand|afbeelding|USER_REQUEST)/.test(info.preview));
      const title =
        info.title ||
        (needsTranscriptTitle ? await firstUserTitleFromTranscript(id) : '') ||
        cleanTitle(info.preview) ||
        (await firstUserTitleFromTranscript(id));
      return {
        sessionId: `antigravity:${id}`,
        title,
        lastModified: info.lastModified,
        cwd: info.cwd,
      };
    }),
  );

  return results.filter((s) => s.title || s.cwd);
};

type TranscriptLine = {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  content?: string;
  error?: unknown;
  exit_code?: number;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: { name?: string; args?: unknown }[];
};

const parseTranscriptModel = (raw?: string): { model?: string; effort?: Effort | null } => {
  if (!raw) {
    return {};
  }
  const suffix = raw.match(EFFORT_SUFFIX)?.[1] as Effort | undefined;
  const base = raw.replace(EFFORT_SUFFIX, '');
  return { model: `antigravity:${base}`, effort: suffix ?? null };
};

/** Leest de volledige chatgeschiedenis van een Antigravity-gesprek (inclusief diffs, commando's en tokenstand). */
export const loadAntigravityHistory = async (rawId: string): Promise<ExternalHistory> => {
  const file = transcriptPath(rawId, true);
  if (!file) {
    return { items: [], turns: [] };
  }
  const text = await readFile(file, 'utf8').catch(() => '');
  const items: ChatItem[] = [];
  const turns: TurnRecord[] = [];
  const pendingTools: ToolItem[] = [];
  let contextTokens = 0;
  let lastRawModel: string | undefined;

  const flushTools = () => {
    for (const tool of pendingTools.splice(0)) {
      tool.done = true;
    }
  };

  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(line) as TranscriptLine;
    } catch {
      continue;
    }
    const idx = entry.step_index ?? items.length;

    if (entry.type === 'USER_INPUT' && entry.content) {
      flushTools();
      const parts = extractPromptParts(entry.content);
      const images = parts.imagePaths.length > 0 ? await loadImageDataUrls(parts.imagePaths) : [];
      if (parts.text || parts.attachments.length > 0 || images.length > 0) {
        items.push({
          kind: 'user',
          id: `agy-u-${idx}`,
          text: parts.text,
          attachments: parts.attachments,
          ...(images.length > 0 ? { images } : {}),
        });
        if (parts.text) {
          turns.push({ role: 'user', provider: 'antigravity', text: parts.text });
        }
      }
    } else if (entry.type === 'PLANNER_RESPONSE') {
      flushTools();
      if (entry.model) {
        lastRawModel = entry.model;
      }
      const stepTokens = (entry.input_tokens ?? 0) + (entry.cache_read_tokens ?? 0) + (entry.output_tokens ?? 0);
      if (stepTokens > 0) {
        contextTokens = stepTokens;
      }
      if (Array.isArray(entry.tool_calls)) {
        entry.tool_calls.forEach((tc, tcIdx) => {
          const mapped = mapAntigravityTool(tc.name ?? 'tool', tc.args);
          const tool: ToolItem = {
            kind: 'tool',
            id: `agy-t-${idx}-${tcIdx}`,
            name: mapped.name,
            input: mapped.input,
            done: false,
          };
          items.push(tool);
          pendingTools.push(tool);
        });
      }
      if (entry.content?.trim()) {
        const clean = entry.content.trim();
        items.push({ kind: 'assistant', id: `agy-a-${idx}`, text: clean, streaming: false });
        turns.push({ role: 'assistant', provider: 'antigravity', text: clean });
      }
    } else if (entry.type === 'GENERIC' && entry.source === 'MODEL') {
      const tool = pendingTools.shift();
      if (tool) {
        const errText = entry.error ? asText(entry.error) : '';
        tool.output = cleanAntigravityOutput(errText || entry.content || '');
        tool.isError = Boolean(entry.error) || (typeof entry.exit_code === 'number' && entry.exit_code !== 0);
        tool.done = true;
      }
    } else if (entry.type === 'ERROR_MESSAGE' && entry.error) {
      items.push({ kind: 'marker', id: `agy-err-${idx}`, text: asText(entry.error) });
    }
  }
  flushTools();

  const { model, effort } = parseTranscriptModel(lastRawModel);
  return {
    items,
    turns,
    ...(contextTokens > 0 ? { contextTokens, maxTokens: maxContextFor(lastRawModel ?? '') } : {}),
    ...(model ? { model, effort } : {}),
  };
};

/** Haalt het gesprek van een Antigravity-subagent op via het conversationId in de output van invoke_subagent. */
export const loadAntigravitySubagent = async (rawParentId: string, toolUseId: string): Promise<ChatItem[]> => {
  const parent = await loadAntigravityHistory(rawParentId);
  const tool = parent.items.find((i): i is ToolItem => i.kind === 'tool' && i.id === toolUseId);
  const match = tool?.output?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!match || match[0] === rawParentId) {
    return [];
  }
  return (await loadAntigravityHistory(match[0])).items;
};

/**
 * Haalt de modellen van het account op met `agy models` (platte tekst: slug, dan weergavenaam) en bewaart ze.
 * Alleen aangeroepen als de gebruiker Antigravity aanzet; zonder inlog stopt de CLI met een melding.
 */
export const discoverAntigravityModels = () =>
  new Promise<{ ok: true; count: number } | { ok: false; message: string }>((resolve) => {
    const child = spawn('agy', ['models'], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, message: error.message });
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      const models = stdout
        .split('\n')
        .filter((line) => line.includes('\t'))
        .map((line) => line.split('\t'))
        .map(([slug, label]) => ({ slug: slug.trim(), label: (label ?? slug).trim() }));
      if (code !== 0 || AUTH.test(stdout + stderr) || models.length === 0) {
        resolve({ ok: false, message: AUTH.test(stdout + stderr) ? 'niet ingelogd: draai `agy login`' : stderr.trim().split('\n').slice(-2).join(' ') || 'geen modellen gevonden' });
        return;
      }
      await saveAntigravityModels(models);
      resolve({ ok: true, count: models.length });
    });
  });
