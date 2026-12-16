import { spawn } from 'node:child_process';
import type { Effort } from '../../shared/protocol.js';
import { saveAntigravityModels, savedAntigravityModels } from '../projects.js';
import { ExternalSession, LIMIT_PATTERN, promptWithAttachments, type ExternalResult, type ExternalRun } from './external.js';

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

/**
 * Antigravity CLI (`agy -p --output-format stream-json`, NDJSON):
 * tool-aanroepen en tekst (text_delta) worden live getoond; het eind-event `result` is de bron voor status en gebruik, en voor
 * de tekst als er niets gestreamd was. Het gesprek gaat voort met `--conversation <id>`.
 */
export class AntigravitySession extends ExternalSession {
  private conversationId: string | null = null;

  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
    let output = false;
    let final: Payload | null = null;
    const startedTools = new Set<string>();
    const streamedText = new Set<string>();

    const handle = (event: Record<string, unknown>) => {
      const kind = String(event.event ?? event.type ?? '');
      const p = payloadOf(event);
      if (p.conversation_id) {
        this.conversationId = p.conversation_id;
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
        if (!startedTools.has(id)) {
          startedTools.add(id);
          output = true;
          this.send({ type: 'tool_start', id, name: p.tool_info?.name ?? p.tool_name ?? 'tool', input: { parameters: p.tool_info?.parameters } });
        }
        if (p.state === 'DONE') {
          const error = p.tool_info?.error;
          this.send({ type: 'tool_end', id, output: asText(error ?? p.tool_info?.output), isError: Boolean(error) });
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
    const result = await this.exec(
      'agy',
      [
        '-p',
        await promptWithAttachments(run.prompt, run.attachments),
        '--output-format',
        'stream-json',
        '--print-timeout',
        '30m',
        '--model',
        slugFor(run.model, run.effort),
        ...mode,
        ...(this.conversationId ? ['--conversation', this.conversationId] : []),
      ],
      {
        cwd: run.cwd,
        prompt: '',
        authPattern: AUTH,
        // Headless kan agy niet om toestemming vragen: een geweigerde actie staat alleen op stderr en de beurt gaat stil door.
        onStderr: (text) => {
          for (const line of text.split('\n').filter((l) => DENIED.test(l))) {
            this.send({ type: 'notice', message: `Antigravity mocht dit niet: ${line.trim()}. Buiten de projectmap, bij MCP-tools of bij gevoelige paden vraagt agy toestemming, en die kan de app niet geven. Kies "Auto" of "Alles toestaan" of doe deze stap zelf in een terminal.` });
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
    this.send({
      type: 'result',
      costUsd: 0,
      usage: { input: usage.input_tokens ?? 0, output: (usage.output_tokens ?? 0) + (usage.thinking_tokens ?? 0), cacheRead: usage.cache_read_tokens ?? 0, cacheCreation: 0 },
      durationMs: Date.now() - started,
      isError: false,
    });
    return { ok: true };
  }
}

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
