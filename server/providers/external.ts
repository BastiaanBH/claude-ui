import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Attachment, ChatItem, Effort, Mode, ProviderId, ServerEvent } from '../../shared/protocol.js';
import { saveUpload } from '../session.js';

export type Send = (event: ServerEvent) => void;
export type TurnRecord = { role: 'user' | 'assistant'; provider: ProviderId; text: string };
export type ExternalHistory = {
  items: ChatItem[];
  turns: TurnRecord[];
  contextTokens?: number;
  maxTokens?: number;
  model?: string;
  effort?: Effort | null;
};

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

const IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/** Tekst voor de CLI; bestanden die de CLI niet direct leest staan op schijf en krijgen een pad, zoals bij Claude. */
export const promptWithAttachments = async (text: string, attachments: Attachment[], includeImages = false) => {
  const parts = await Promise.all(
    attachments
      .filter((a) => includeImages || a.kind !== 'image')
      .map(async (a) => {
        if (a.kind === 'image') {
          return `<afbeelding naam="${a.name}" pad="${await saveUpload(a)}" />`;
        }
        if (a.kind === 'file' || a.data.length > 48_000) {
          return `<bijlage naam="${a.name}" pad="${await saveUpload(a)}" />`;
        }
        return `<bestand naam="${a.name}">\n${a.data}\n</bestand>`;
      }),
  );
  return [...parts, text].join('\n\n');
};

/** Haalt de schone gebruikerstekst en bijlagen uit een ruwe prompt (zonder <USER_REQUEST>, handoff of shell-context). */
export const extractPromptParts = (raw: string): { text: string; attachments: string[]; imagePaths: string[] } => {
  const userReq = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(raw);
  let body = userReq ? userReq[1] : raw;
  body = body
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>\s*/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>\s*/g, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>\s*/g, '')
    .replace(/<eerder-in-dit-gesprek>[\s\S]*?<\/eerder-in-dit-gesprek>\s*/g, '')
    .replace(/<bash-input>[\s\S]*?<\/bash-stdout>(?:\s*<bash-exit-code>\d+<\/bash-exit-code>)?\s*/g, '');

  const attachments: string[] = [];
  const imagePaths: string[] = [];
  body = body.replace(/<afbeelding\s+naam="([^"]+)"(?:\s+pad="([^"]+)")?\s*\/>\s*/g, (_, name: string, p?: string) => {
    if (p && existsSync(p)) {
      imagePaths.push(p);
    } else {
      attachments.push(name);
    }
    return '';
  });
  body = body.replace(/<bijlage\s+naam="([^"]+)"[^>]*\/>\s*/g, (_, name: string) => {
    attachments.push(name);
    return '';
  });
  body = body.replace(/<bestand\s+naam="([^"]+)"[^>]*>[\s\S]*?<\/bestand>\s*/g, (_, name: string) => {
    attachments.push(name);
    return '';
  });

  return { text: body.trim(), attachments, imagePaths };
};

export const loadImageDataUrls = async (paths: string[]): Promise<string[]> => {
  const urls = await Promise.all(
    paths.map(async (p) => {
      const mime = IMAGE_MIMES[path.extname(p).toLowerCase()];
      if (!mime) return null;
      const buf = await readFile(p).catch(() => null);
      return buf && buf.length <= 10 * 1024 * 1024 ? `data:${mime};base64,${buf.toString('base64')}` : null;
    }),
  );
  return urls.filter((u): u is string => Boolean(u));
};

export const cleanTitle = (raw: string): string => {
  const { text, attachments } = extractPromptParts(raw);
  const firstLine = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (firstLine) {
    return firstLine.replace(/\s+/g, ' ').slice(0, 140);
  }
  return attachments.length > 0 ? attachments.join(', ') : '';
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
