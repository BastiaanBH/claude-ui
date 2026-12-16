import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AutoCompactSettings, ConfigInfo, Mode, ScopeSettings } from '../shared/protocol.js';

type Scope = ScopeSettings['scope'];
type RuleList = 'allow' | 'ask' | 'deny';

export const defaultClaudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');

const memoryPaths = (cwd: string, claudeDir = defaultClaudeDir()) => [
  { label: `Gebruiker (${claudeDir.replace(homedir(), '~')}/CLAUDE.md)`, path: path.join(claudeDir, 'CLAUDE.md') },
  { label: 'Project (CLAUDE.md)', path: path.join(cwd, 'CLAUDE.md') },
  { label: 'Project, lokaal (CLAUDE.local.md)', path: path.join(cwd, 'CLAUDE.local.md') },
];

const settingsPaths = (cwd: string, claudeDir = defaultClaudeDir()): { scope: Scope; path: string }[] => [
  { scope: 'user', path: path.join(claudeDir, 'settings.json') },
  { scope: 'project', path: path.join(cwd, '.claude', 'settings.json') },
  { scope: 'local', path: path.join(cwd, '.claude', 'settings.local.json') },
];

const readText = (file: string) => readFile(file, 'utf8').catch(() => null);

const readJson = async (file: string): Promise<Record<string, any>> => {
  const text = await readText(file);
  if (!text?.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} is geen geldige JSON; pas hem eerst handmatig aan.`);
  }
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

const hooksOf = (settings: Record<string, any>) =>
  Object.entries((settings.hooks ?? {}) as Record<string, any[]>).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((group) =>
      (Array.isArray(group?.hooks) ? group.hooks : []).map((hook: any) => ({
        event,
        matcher: typeof group.matcher === 'string' ? group.matcher : '',
        command: String(hook?.command ?? hook?.prompt ?? hook?.url ?? hook?.type ?? ''),
      })),
    ),
  );

const VALID_MODES = new Set<Mode>(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']);

/** Leest permissions.defaultMode uit de Claude Code-settings (local > project > user) voor providers die niet via de Claude SDK lopen. */
export const defaultPermissionMode = async (cwd: string, claudeDir?: string): Promise<Mode | null> => {
  let mode: Mode | null = null;
  for (const { path: file } of settingsPaths(cwd, claudeDir)) {
    const settings = await readJson(file).catch((): Record<string, any> => ({}));
    const candidate = settings.permissions?.defaultMode;
    if (typeof candidate === 'string' && VALID_MODES.has(candidate as Mode)) {
      mode = candidate as Mode;
    }
  }
  return mode;
};

export const readAutoCompact = async (claudeDir = defaultClaudeDir()): Promise<AutoCompactSettings> => {
  const settings = await readJson(path.join(claudeDir, 'settings.json')).catch((): Record<string, any> => ({}));
  const enabled = settings.autoCompactEnabled !== false;
  if (typeof settings.autoCompactWindow === 'number' && settings.autoCompactWindow >= 100_000) {
    return { enabled, window: settings.autoCompactWindow };
  }
  const modelSettings = settings.modelSettings as Record<string, { autoCompactWindow?: unknown }> | undefined;
  if (modelSettings && typeof modelSettings === 'object') {
    for (const entry of Object.values(modelSettings)) {
      if (typeof entry?.autoCompactWindow === 'number' && entry.autoCompactWindow >= 100_000) {
        return { enabled, window: entry.autoCompactWindow };
      }
    }
  }
  return { enabled, window: 'auto' };
};

export const saveAutoCompact = async (next: AutoCompactSettings, claudeDir = defaultClaudeDir()): Promise<AutoCompactSettings> => {
  const file = path.join(claudeDir, 'settings.json');
  const settings = await readJson(file).catch((): Record<string, any> => ({}));
  settings.autoCompactEnabled = next.enabled;
  const windowValue: 'auto' | number = next.window === 'auto' ? 'auto' : Math.max(100_000, Math.round(next.window));
  if (windowValue === 'auto') {
    delete settings.autoCompactWindow;
    if (settings.modelSettings && typeof settings.modelSettings === 'object') {
      for (const entry of Object.values(settings.modelSettings as Record<string, Record<string, unknown>>)) {
        if (entry && typeof entry.autoCompactWindow === 'number') {
          entry.autoCompactWindow = 'auto';
        }
      }
    }
  } else {
    settings.autoCompactWindow = windowValue;
    if (settings.modelSettings && typeof settings.modelSettings === 'object') {
      for (const entry of Object.values(settings.modelSettings as Record<string, Record<string, unknown>>)) {
        if (entry && 'autoCompactWindow' in entry) {
          delete entry.autoCompactWindow;
        }
      }
    }
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`);
  return { enabled: next.enabled, window: windowValue };
};

export const readConfig = async (cwd: string, claudeDir?: string): Promise<ConfigInfo> => {
  const memory = await Promise.all(
    memoryPaths(cwd, claudeDir).map(async (m) => {
      const content = await readText(m.path);
      return { ...m, exists: content !== null, content: content ?? '' };
    }),
  );
  const scopes = await Promise.all(
    settingsPaths(cwd, claudeDir).map(async ({ scope, path: file }): Promise<ScopeSettings> => {
      try {
        const settings = await readJson(file);
        const permissions = settings.permissions ?? {};
        return {
          scope,
          path: file,
          allow: strings(permissions.allow),
          ask: strings(permissions.ask),
          deny: strings(permissions.deny),
          hooks: hooksOf(settings),
        };
      } catch (error) {
        return { scope, path: file, allow: [], ask: [], deny: [], hooks: [], error: (error as Error).message };
      }
    }),
  );
  return { memory, scopes };
};

export const saveMemory = async (cwd: string, file: string, content: string, claudeDir?: string) => {
  if (!memoryPaths(cwd, claudeDir).some((m) => m.path === file)) {
    throw new Error('Dit bestand mag je hier niet bewerken.');
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
};

export const changeRule = async (cwd: string, scope: Scope, list: RuleList, rule: string, remove: boolean, claudeDir?: string) => {
  const target = settingsPaths(cwd, claudeDir).find((s) => s.scope === scope);
  if (!target || !['allow', 'ask', 'deny'].includes(list)) {
    throw new Error('Onbekende instelling.');
  }
  const settings = await readJson(target.path);
  const permissions = (settings.permissions ??= {});
  const current = strings(permissions[list]);
  permissions[list] = remove ? current.filter((r) => r !== rule) : current.includes(rule) ? current : [...current, rule];
  await mkdir(path.dirname(target.path), { recursive: true });
  await writeFile(target.path, `${JSON.stringify(settings, null, 2)}\n`);
};
