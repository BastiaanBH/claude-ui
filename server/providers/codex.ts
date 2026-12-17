import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { ChatItem, Effort, ToolItem, Usage } from '../../shared/protocol.js';
import { saveUpload } from '../session.js';
import type { RawProviderSession } from './antigravity.js';
import {
  canWrite,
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

// Staat alleen in stderr/stdout als Codex niet (meer) is ingelogd.
const AUTH = /sign in again|log out and sign in|Could not validate your refresh token|Could not parse your authentication token|not logged in/i;

type Item = {
  id: string;
  type: string;
  text?: string;
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  changes?: { path: string; kind: string }[];
  server?: string;
  tool?: string;
  arguments?: unknown;
  result?: unknown;
  error?: { message?: string } | string | null;
  query?: string;
  message?: string;
};

type CodexEvent = {
  type: string;
  thread_id?: string;
  item?: Item;
  usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
  message?: string;
};

const asText = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value));

/**
 * Eén Codex-gesprek via `codex exec --json` (JSONL-events), per beurt een proces; `exec resume` zet het gesprek voort.
 * Gebouwd op het gedocumenteerde ThreadEvent-formaat; de events komen als hele items binnen, zonder tekst-streaming.
 */
export class CodexSession extends ExternalSession {
  private threadId: string | null;

  constructor(send: Send, initialThreadId: string | null = null) {
    super(send);
    this.threadId = initialThreadId;
  }

  get id() {
    return this.threadId;
  }

  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
    let output = false;
    let emittedInit = false;
    let failure = '';
    const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

    const emitInit = (threadId: string) => {
      if (emittedInit) {
        return;
      }
      emittedInit = true;
      this.send({
        type: 'init',
        sessionId: `openai:${threadId}`,
        model: `openai:${run.model}`,
        cwd: run.cwd,
        permissionMode: run.mode ?? 'default',
        apiKeySource: 'none',
      });
    };

    if (this.threadId) {
      emitInit(this.threadId);
    }

    const handle = (event: CodexEvent) => {
      const item = event.item;
      if (event.type === 'thread.started' && event.thread_id) {
        this.threadId = event.thread_id;
        emitInit(event.thread_id);
      } else if (event.type === 'turn.completed' && event.usage) {
        usage.input += (event.usage.input_tokens ?? 0) - (event.usage.cached_input_tokens ?? 0);
        usage.cacheRead += event.usage.cached_input_tokens ?? 0;
        usage.output += event.usage.output_tokens ?? 0;
      } else if (event.type === 'turn.failed' || event.type === 'error') {
        failure = event.error?.message ?? event.message ?? failure;
      } else if (item && event.type === 'item.started' && item.type === 'command_execution') {
        output = true;
        this.send({ type: 'tool_start', id: item.id, name: 'Bash', input: { command: item.command ?? '' } });
      } else if (item && event.type === 'item.completed') {
        if (item.type === 'agent_message' && item.text) {
          output = true;
          this.send({ type: 'text_start', id: item.id });
          this.send({ type: 'text_delta', id: item.id, text: item.text });
          this.send({ type: 'text_end', id: item.id });
        } else if (item.type === 'command_execution') {
          output = true;
          this.send({ type: 'tool_end', id: item.id, output: item.aggregated_output ?? '', isError: (item.exit_code ?? 0) !== 0 });
        } else if (item.type === 'file_change') {
          output = true;
          const summary = (item.changes ?? []).map((c) => `${c.kind} ${c.path}`).join('\n');
          this.send({ type: 'tool_start', id: item.id, name: 'FileChange', input: { changes: item.changes ?? [] } });
          this.send({ type: 'tool_end', id: item.id, output: summary, isError: false });
        } else if (item.type === 'mcp_tool_call') {
          output = true;
          this.send({ type: 'tool_start', id: item.id, name: `mcp__${item.server ?? 'mcp'}__${item.tool ?? 'tool'}`, input: { arguments: item.arguments } });
          this.send({ type: 'tool_end', id: item.id, output: asText(item.error ?? item.result), isError: Boolean(item.error) });
        } else if (item.type === 'web_search') {
          output = true;
          this.send({ type: 'tool_start', id: item.id, name: 'WebSearch', input: { query: item.query ?? '' } });
          this.send({ type: 'tool_end', id: item.id, output: '', isError: false });
        } else if (item.type === 'error' && item.message) {
          this.send({ type: 'notice', message: `Codex: ${item.message}` });
        }
      }
    };

    // Opties vóór `resume`: het zijn opties van `exec` zelf. `-i` slikt meerdere waarden, dus er moet altijd een optie achter staan.
    const images = await Promise.all(run.attachments.filter((a) => a.kind === 'image').map(saveUpload));
    const args = [
      'exec',
      ...images.flatMap((file) => ['-i', file]),
      '--json',
      '--skip-git-repo-check',
      '-m',
      run.model,
      ...(run.effort ? ['-c', `model_reasoning_effort="${run.effort}"`] : []),
      '-c',
      `sandbox_mode="${canWrite(run.mode) ? 'workspace-write' : 'read-only'}"`,
      '-c',
      'approval_policy="never"',
      ...(this.threadId ? ['resume', this.threadId] : []),
      '-',
    ];
    const result = await this.exec('codex', args, {
      cwd: run.cwd,
      prompt: await promptWithAttachments(run.prompt, run.attachments),
      authPattern: AUTH,
      onLine: (line) => {
        try {
          handle(JSON.parse(line) as CodexEvent);
        } catch {
          // geen JSON (bv. een logregel): negeren
        }
      },
    });

    if (this.interrupted) {
      return { ok: false, kind: 'interrupted', message: 'Gestopt', output };
    }
    if (result.missing) {
      return { ok: false, kind: 'error', message: '`codex` niet gevonden', output };
    }
    if (result.auth) {
      return { ok: false, kind: 'auth', message: 'Codex is niet ingelogd: draai `codex login` in een terminal', output };
    }
    const message = failure || result.stderr.trim().split('\n').slice(-3).join('\n');
    if (result.code !== 0 || failure) {
      return { ok: false, kind: LIMIT_PATTERN.test(message) ? 'limit' : 'error', message: message || `Codex stopte met code ${result.code}`, output };
    }
    this.send({ type: 'result', costUsd: 0, usage, durationMs: Date.now() - started, isError: false });
    return { ok: true };
  }
}

const codexSessionsDir = () => path.join(process.env.CODEX_HOME ?? path.join(homedir(), '.codex'), 'sessions');

const walkRollouts = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        return walkRollouts(full);
      }
      return e.name.endsWith('.jsonl') ? [full] : [];
    }),
  );
  return nested.flat();
};

const summaryCache = new Map<string, { mtimeMs: number; summary: RawProviderSession | null }>();

const readRolloutSummary = async (file: string, mtimeMs: number): Promise<RawProviderSession | null> => {
  const cached = summaryCache.get(file);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.summary;
  }
  let id = '';
  let cwd = '';
  let title = '';
  const lines = createInterface({ input: createReadStream(file) });
  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; payload?: Record<string, unknown> };
      const p = entry.payload ?? {};
      if (entry.type === 'session_meta') {
        id = typeof p.id === 'string' ? p.id : id;
        cwd = typeof p.cwd === 'string' ? p.cwd : cwd;
      } else if (entry.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
        title = cleanTitle(p.message);
        if (id && cwd && title) {
          lines.close();
          break;
        }
      }
    } catch {
      // negeer
    }
  }
  const summary = id && cwd && title ? { sessionId: `openai:${id}`, title, lastModified: mtimeMs, cwd } : null;
  summaryCache.set(file, { mtimeMs, summary });
  return summary;
};

export const listCodexSessions = async (): Promise<RawProviderSession[]> => {
  const files = await walkRollouts(codexSessionsDir());
  const summaries = await Promise.all(
    files.map(async (file) => {
      const st = await stat(file).catch(() => null);
      return st ? readRolloutSummary(file, st.mtimeMs) : null;
    }),
  );
  return summaries.filter((s): s is RawProviderSession => Boolean(s));
};

const mapCodexCall = (name: string, rawArgs: unknown): { name: string; input: Record<string, unknown> } => {
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs) as unknown;
      args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { command: rawArgs };
    } catch {
      args = { command: rawArgs };
    }
  } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    args = rawArgs as Record<string, unknown>;
  }
  if (name === 'exec_command' || name === 'shell' || name === 'shell_command') {
    const cmd = Array.isArray(args.command) ? args.command.join(' ') : typeof args.cmd === 'string' ? args.cmd : typeof args.command === 'string' ? args.command : '';
    return { name: 'Bash', input: { command: cmd } };
  }
  return { name, input: args };
};

export const loadCodexHistory = async (threadId: string): Promise<ExternalHistory> => {
  const files = await walkRollouts(codexSessionsDir());
  const file = files.find((f) => f.endsWith(`${threadId}.jsonl`));
  if (!file) {
    return { items: [], turns: [] };
  }
  const text = await readFile(file, 'utf8').catch(() => '');
  const items: ChatItem[] = [];
  const turns: TurnRecord[] = [];
  const calls = new Map<string, ToolItem>();
  let contextTokens = 0;
  let maxTokens = 258_400;
  let model: string | undefined;
  let effort: Effort | null = null;
  let seq = 0;

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: { type?: string; payload?: Record<string, unknown> };
    try {
      entry = JSON.parse(line) as { type?: string; payload?: Record<string, unknown> };
    } catch {
      continue;
    }
    const p = entry.payload ?? {};
    if (entry.type === 'turn_context') {
      if (typeof p.model === 'string') model = `openai:${p.model}`;
      if (typeof p.effort === 'string') effort = p.effort as Effort;
    } else if (entry.type === 'event_msg') {
      if (p.type === 'task_started' && typeof p.model_context_window === 'number') {
        maxTokens = p.model_context_window;
      } else if (p.type === 'token_count') {
        const info = (p.info as { last_token_usage?: { total_tokens?: number } } | undefined)?.last_token_usage;
        if (info?.total_tokens) contextTokens = info.total_tokens;
      } else if (p.type === 'user_message' && typeof p.message === 'string') {
        const parts = extractPromptParts(p.message);
        const localImgs = Array.isArray(p.local_images) ? p.local_images.filter((x): x is string => typeof x === 'string') : [];
        const images = await loadImageDataUrls([...parts.imagePaths, ...localImgs]);
        if (parts.text || parts.attachments.length > 0 || images.length > 0) {
          items.push({
            kind: 'user',
            id: `codex-u-${++seq}`,
            text: parts.text,
            attachments: parts.attachments,
            ...(images.length > 0 ? { images } : {}),
          });
          if (parts.text) turns.push({ role: 'user', provider: 'openai', text: parts.text });
        }
      }
    } else if (entry.type === 'response_item') {
      if (p.type === 'message' && p.role === 'assistant' && Array.isArray(p.content)) {
        const msg = (p.content as { type?: string; text?: string }[])
          .filter((b) => b.type === 'output_text' && b.text)
          .map((b) => b.text!.trim())
          .filter(Boolean)
          .join('\n\n');
        if (msg) {
          items.push({ kind: 'assistant', id: `codex-a-${++seq}`, text: msg, streaming: false });
          turns.push({ role: 'assistant', provider: 'openai', text: msg });
        }
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const callId = typeof p.call_id === 'string' ? p.call_id : `codex-t-${++seq}`;
        const mapped = mapCodexCall(typeof p.name === 'string' ? p.name : 'tool', p.arguments ?? p.input);
        const tool: ToolItem = { kind: 'tool', id: callId, name: mapped.name, input: mapped.input, done: false };
        calls.set(callId, tool);
        items.push(tool);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const callId = typeof p.call_id === 'string' ? p.call_id : '';
        const tool = calls.get(callId);
        if (tool) {
          tool.output = asText(p.output);
          tool.done = true;
        }
      } else if (p.type === 'web_search_call') {
        const action = (p.action as { query?: string } | undefined) ?? {};
        items.push({ kind: 'tool', id: `codex-ws-${++seq}`, name: 'WebSearch', input: { query: action.query ?? '' }, output: '', done: true });
      }
    }
  }

  for (const tool of calls.values()) {
    tool.done = true;
  }

  return {
    items,
    turns,
    ...(contextTokens > 0 ? { contextTokens, maxTokens } : {}),
    ...(model ? { model, effort } : {}),
  };
};
