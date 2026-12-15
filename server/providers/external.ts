import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Attachment, Effort, Mode, ServerEvent } from '../../shared/protocol.js';
import { saveUpload } from '../session.js';

export type Send = (event: ServerEvent) => void;

export type ExternalRun = {
  cwd: string;
  model: string;
  effort: Effort | null;
  mode: Mode | null;
  prompt: string;
  attachments: Attachment[];
};

/** output: er is al tekst of een tool-aanroep getoond; dan is opnieuw proberen op een andere provider niet meer netjes. */
export type ExternalResult = { ok: true } | { ok: false; kind: 'auth' | 'limit' | 'error' | 'interrupted'; message: string; output: boolean };

/** Codex en Gemini kunnen hier niet om toestemming vragen: schrijven mag alleen als de permissiemodus dat al toestaat. */
export const canWrite = (mode: Mode | null) => mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions' || mode === 'dontAsk';

export const LIMIT_PATTERN = /rate.?limit|usage limit|quota|resource_exhausted|\b429\b/i;

/** Tekst voor de CLI; bestanden die de CLI niet direct leest staan op schijf en krijgen een pad, zoals bij Claude. */
export const promptWithAttachments = async (text: string, attachments: Attachment[]) => {
  const parts = await Promise.all(
    attachments
      .filter((a) => a.kind !== 'image')
      .map(async (a) => (a.kind === 'file' ? `<bijlage naam="${a.name}" pad="${await saveUpload(a)}" />` : `<bestand naam="${a.name}">\n${a.data}\n</bestand>`)),
  );
  return [...parts, text].join('\n\n');
};

export abstract class ExternalSession {
  protected child: ChildProcess | null = null;
  protected interrupted = false;

  constructor(protected readonly send: Send) {}

  abstract run(run: ExternalRun): Promise<ExternalResult>;

  interrupt() {
    this.interrupted = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    child.kill('SIGINT');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        }, 2000).unref();
      }
    }, 3000).unref();
  }

  close() {
    this.child?.kill('SIGTERM');
  }

  /**
   * Draait de CLI met de prompt op stdin en geeft elke regel stdout aan onLine. authPattern: komt dit op stdout of stderr
   * voorbij, dan wordt het proces gestopt (een CLI die niet ingelogd is, kan zelf een inlogflow starten).
   */
  protected exec(command: string, args: string[], options: { cwd: string; prompt: string; authPattern: RegExp; env?: NodeJS.ProcessEnv; onLine?: (line: string) => void; onStderr?: (text: string) => void }) {
    return new Promise<{ code: number | null; stdout: string; stderr: string; auth: boolean; missing: boolean }>((resolve) => {
      let stdout = '';
      let stderr = '';
      let auth = false;
      let missing = false;
      const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      this.child = child;
      const watch = (chunk: string) => {
        if (!auth && options.authPattern.test(chunk)) {
          auth = true;
          child.kill('SIGTERM');
        }
      };
      createInterface({ input: child.stdout }).on('line', (line) => {
        stdout += `${line}\n`;
        // Tekst van het model staat in JSON-regels en mag het patroon bevatten; alleen losse regels (banners) tellen.
        if (!/^\s*[{}[\]"]/.test(line)) {
          watch(line);
        }
        options.onLine?.(line);
      });
      child.stderr.on('data', (data: Buffer) => {
        const text = data.toString();
        stderr = (stderr + text).slice(-8000);
        watch(text);
        options.onStderr?.(text);
      });
      let settled = false;
      const finish = (code: number | null) => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.child === child) {
          this.child = null;
        }
        resolve({ code, stdout, stderr, auth, missing });
      };
      child.on('error', (error: NodeJS.ErrnoException) => {
        missing = error.code === 'ENOENT';
        stderr += error.message;
        finish(null);
      });
      child.on('close', (code) => finish(code));
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.prompt);
    });
  }
}
