import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { LimitGroup, LimitWindow, Limits, ProviderLimits } from '../../shared/protocol.js';
import { getLastLimits } from '../session.js';
import { saveGeminiUsage, savedGeminiUsage, savedProviders } from '../projects.js';

const codexHome = () => process.env.CODEX_HOME ?? path.join(homedir(), '.codex');

type RawWindow = { used_percent?: number; resets_at?: number };
const toWindow = (w?: RawWindow): LimitWindow | undefined => {
  if (w?.used_percent === undefined || !w.resets_at) {
    return undefined;
  }
  // Een venster dat al voorbij is, is weer leeg.
  return w.resets_at * 1000 < Date.now() ? { percentage: 0, resetsAt: w.resets_at } : { percentage: Math.round(w.used_percent), resetsAt: w.resets_at };
};

const sortedDesc = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).sort().reverse();

/** Nieuwste rollout-bestanden van Codex, nieuwste eerst: sessions/JJJJ/MM/DD/rollout-*.jsonl. */
const recentRollouts = async (max: number) => {
  const root = path.join(codexHome(), 'sessions');
  const files: string[] = [];
  for (const year of await sortedDesc(root)) {
    for (const month of await sortedDesc(path.join(root, year))) {
      for (const day of await sortedDesc(path.join(root, year, month))) {
        for (const file of await sortedDesc(path.join(root, year, month, day))) {
          files.push(path.join(root, year, month, day, file));
          if (files.length >= max) {
            return files;
          }
        }
      }
    }
  }
  return files;
};

const tail = async (file: string, bytes: number) => {
  const handle = await open(file, 'r');
  try {
    const { size } = await stat(file);
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
};

/**
 * Codex schrijft na elke stap zijn 5-uurs- en weeklimiet (token_count.rate_limits) in het rollout-bestand;
 * de laatste regel daarmee is de actuele stand.
 */
export const codexLimits = async (): Promise<Limits> => {
  for (const file of await recentRollouts(5)) {
    const lines = (await tail(file, 512 * 1024).catch(() => '')).split('\n').reverse();
    for (const line of lines) {
      if (!line.includes('"rate_limits"')) {
        continue;
      }
      try {
        const limits = (JSON.parse(line) as { payload?: { rate_limits?: { primary?: RawWindow; secondary?: RawWindow } } }).payload?.rate_limits;
        if (limits) {
          return { fiveHour: toWindow(limits.primary), sevenDay: toWindow(limits.secondary) };
        }
      } catch {
        // halve regel aan het begin van het stuk: overslaan
      }
    }
  }
  return {};
};

const today = () => new Date().toISOString().slice(0, 10);

export const geminiLimits = (): Limits => {
  const { usage, cap } = savedGeminiUsage();
  const count = usage?.date === today() ? usage.count : 0;
  const midnight = new Date();
  midnight.setUTCHours(24, 0, 0, 0);
  return { day: { percentage: Math.min(100, Math.round((count / cap) * 100)), resetsAt: Math.round(midnight.getTime() / 1000) } };
};

export const countGeminiCall = async () => {
  const { usage } = savedGeminiUsage();
  await saveGeminiUsage({ date: today(), count: (usage?.date === today() ? usage.count : 0) + 1 });
};

type AgyUsage = { command?: { data?: { groups?: { name: string; buckets?: { window?: string; remaining_fraction?: number; reset_time?: string }[] }[] } } };

const AGY_TTL_MS = 2 * 60 * 1000;
let agyCache: { at: number; groups: LimitGroup[] } | null = null;

/**
 * Quotum van Antigravity via `agy usage --json` (kost geen tokens): per groep `buckets` met window "5h"/"weekly",
 * remaining_fraction (0-1) en reset_time (ISO). Hooguit eens per 2 minuten, en alleen als de gebruiker Antigravity aanzette.
 */
const antigravityGroups = async (): Promise<LimitGroup[] | undefined> => {
  if (!savedProviders().antigravity) {
    return undefined;
  }
  if (agyCache && Date.now() - agyCache.at < AGY_TTL_MS) {
    return agyCache.groups;
  }
  const stdout = await new Promise<string>((resolve) => {
    let out = '';
    const child = spawn('agy', ['usage', '--json'], { stdio: ['ignore', 'pipe', 'ignore'], env: process.env });
    const timer = setTimeout(() => child.kill('SIGTERM'), 20000);
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', () => resolve(''));
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
  let parsed: AgyUsage | null = null;
  try {
    const start = stdout.indexOf('{');
    const end = stdout.lastIndexOf('}');
    parsed = start >= 0 && end > start ? (JSON.parse(stdout.slice(start, end + 1)) as AgyUsage) : null;
  } catch {
    return agyCache?.groups;
  }
  if (!parsed) {
    return agyCache?.groups;
  }
  const window = (buckets: NonNullable<NonNullable<NonNullable<AgyUsage['command']>['data']>['groups']>[number]['buckets'], name: string): LimitWindow | undefined => {
    const bucket = buckets?.find((b) => b.window === name);
    return bucket?.remaining_fraction === undefined || !bucket.reset_time
      ? undefined
      : { percentage: Math.round((1 - bucket.remaining_fraction) * 100), resetsAt: Math.round(Date.parse(bucket.reset_time) / 1000) };
  };
  const groups = (parsed.command?.data?.groups ?? []).map((g): LimitGroup => ({
    name: g.name,
    family: /claude|gpt/i.test(g.name) ? 'claude' : 'gemini',
    limits: { fiveHour: window(g.buckets, '5h'), sevenDay: window(g.buckets, 'weekly') },
  }));
  agyCache = { at: Date.now(), groups };
  return groups;
};

/** Na een beurt via Antigravity: het quotum is veranderd, de volgende uitlezing moet vers zijn. */
export const refreshAntigravityUsage = () => {
  agyCache = null;
};

export const providerLimits = async (): Promise<ProviderLimits> => {
  const groups = await antigravityGroups();
  return {
    openai: await codexLimits(),
    gemini: geminiLimits(),
    antigravity: groups ? { fiveHour: worst(groups.map((g) => g.limits.fiveHour)), sevenDay: worst(groups.map((g) => g.limits.sevenDay)) } : {},
    antigravityGroups: groups,
  };
};

const worst = (windows: (LimitWindow | undefined)[]) =>
  windows.filter((w): w is LimitWindow => Boolean(w)).sort((a, b) => b.percentage - a.percentage)[0];

/** Hoogste gebruik over alle vensters van een provider (0-100); onbekend telt als 0. */
export const usedPercent = (limits: Limits | undefined) =>
  Math.max(0, ...[limits?.fiveHour, limits?.sevenDay, limits?.day].map((w) => w?.percentage ?? 0));

export const claudeLimits = (accountId?: string): Limits => getLastLimits(accountId);
