import { ExternalSession, LIMIT_PATTERN, promptWithAttachments, type ExternalResult, type ExternalRun } from './external.js';
import { countGeminiCall } from './limits.js';

// De CLI start bij ontbrekende of verlopen inlog zelf Google-OAuth (en opent de browser): dan direct stoppen.
const AUTH = /Code Assist login required|Waiting for authentication|FatalAuthenticationError|accounts\.google\.com|Please set an Auth method/i;

type GeminiJson = {
  response?: string;
  error?: { type?: string; message?: string };
  stats?: { models?: Record<string, { tokens?: { prompt?: number; candidates?: number; cached?: number } }> };
};

const approvalMode = (mode: ExternalRun['mode']) => (mode === 'acceptEdits' ? 'auto_edit' : mode === 'auto' || mode === 'bypassPermissions' || mode === 'dontAsk' ? 'yolo' : 'default');

/**
 * Gemini CLI (0.10): per beurt één `gemini -o json`-aanroep. De CLI streamt niet en kent geen sessies, dus het antwoord
 * komt in één keer en de gespreksgeschiedenis zit in de prompt (door de Conversation meegegeven).
 * In de standaardmodus kan de CLI zonder terminal niet om toestemming vragen; tools die dat nodig hebben worden dan geweigerd.
 */
export class GeminiSession extends ExternalSession {
  async run(run: ExternalRun): Promise<ExternalResult> {
    this.interrupted = false;
    const started = Date.now();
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
    const id = `gemini-${started}`;
    this.send({ type: 'text_start', id });
    this.send({ type: 'text_delta', id, text: parsed?.response ?? result.stdout.trim() });
    this.send({ type: 'text_end', id });
    const tokens = Object.values(parsed?.stats?.models ?? {}).map((m) => m.tokens ?? {});
    const sum = (key: 'prompt' | 'candidates' | 'cached') => tokens.reduce((total, t) => total + (t[key] ?? 0), 0);
    this.send({
      type: 'result',
      costUsd: 0,
      usage: { input: Math.max(0, sum('prompt') - sum('cached')), output: sum('candidates'), cacheRead: sum('cached'), cacheCreation: 0 },
      durationMs: Date.now() - started,
      isError: false,
    });
    return { ok: true };
  }
}
