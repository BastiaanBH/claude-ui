import type { Usage } from '../../shared/protocol.js';
import { saveUpload } from '../session.js';
import { ExternalSession, LIMIT_PATTERN, canWrite, promptWithAttachments, type ExternalResult, type ExternalRun } from './external.js';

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
  private threadId: string | null = null;

  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
    let output = false;
    let failure = '';
    const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

    const handle = (event: CodexEvent) => {
      const item = event.item;
      if (event.type === 'thread.started' && event.thread_id) {
        this.threadId = event.thread_id;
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
