import { listSessions, query, type Query, type SDKResultMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { EventEmitter, on } from 'node:events';
import { constants, createReadStream, existsSync, readFileSync } from 'node:fs';
import { access, appendFile, cp, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { AdvisorModel, ClaudeAccount, Effort, Limits, Mode, ModelOption, ProviderId, SavedTabs, SessionSummary, UiSettings } from '../shared/protocol.js';
import { claudeEnv, defaultClaudeDir, isHomeClaudeDir, readAdvisorSync } from './config.js';
import { listAntigravitySessions, type RawProviderSession } from './providers/antigravity.js';
import { listCodexSessions } from './providers/codex.js';
import { listGeminiSessions } from './providers/gemini.js';

export const DEFAULT_ACCOUNT_ID = 'default';

const configDir = path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'claude-ui');
const recentFile = path.join(configDir, 'recent.json');

const configFile = path.join(configDir, 'config.json');

// De standaardmap: projecten worden alleen hierbinnen geopend. Instelbaar in de app (config.json).
const defaultRoot = () => {
  const github = path.join(homedir(), 'GitHub');
  return existsSync(github) ? github : homedir();
};

type AccountState = {
  model?: string | null;
  effort?: Effort | null;
  advisor?: AdvisorModel | null;
  mode?: Mode | null;
  limits?: Limits;
  contextMax?: number;
  duplicateConnectors?: string[];
};

type Config = {
  root?: string;
  model?: string | null;
  effort?: Effort | null;
  advisor?: AdvisorModel | null;
  mode?: Mode | null;
  tabs?: SavedTabs;
  limits?: Limits;
  contextMax?: number;
  duplicateConnectors?: string[];
  ui?: UiSettings;
  geminiUsage?: { date: string; count: number };
  geminiDailyCap?: number;
  providers?: Partial<Record<ProviderId, boolean>>;
  antigravityModels?: { slug: string; label: string }[];
  accounts?: ClaudeAccount[];
  projectAccounts?: Record<string, string>;
  accountState?: Record<string, AccountState>;
  sessionMeta?: Record<string, { title?: string; cwd?: string }>;
};

const readConfig = (): Config => {
  try {
    return JSON.parse(readFileSync(configFile, 'utf8'));
  } catch {
    return {};
  }
};

let root = path.resolve(process.env.CLAUDE_UI_ROOT ?? readConfig().root ?? defaultRoot());

export const getRoot = () => root;

export const setRoot = async (dir: string) => {
  const resolved = path.resolve(dir.replace(/^~(?=$|\/)/, homedir()));
  if (!(await isDirectory(resolved))) {
    throw new Error(`Map bestaat niet: ${resolved}`);
  }
  root = resolved;
  await writeConfig({ root });
  return root;
};

const writeConfig = async (update: Config) => {
  await mkdir(configDir, { recursive: true });
  await writeFile(configFile, JSON.stringify({ ...readConfig(), ...update }, null, 2));
};

const resolveHome = (dir: string) => path.resolve(dir.replace(/^~(?=$|\/)/, homedir()));

export const savedAccounts = (): ClaudeAccount[] => {
  const list = readConfig().accounts ?? [];
  const hasDefault = list.some((a) => a.id === DEFAULT_ACCOUNT_ID);
  const fallback: ClaudeAccount = { id: DEFAULT_ACCOUNT_ID, name: 'Standaard', configDir: defaultClaudeDir() };
  return hasDefault ? list : [fallback, ...list];
};

export const accountById = (id?: string): ClaudeAccount => {
  const accounts = savedAccounts();
  return accounts.find((a) => a.id === id) ?? accounts[0];
};

export const accountConfigDir = (id?: string) => accountById(id).configDir;

export const addAccount = async (name: string, rawConfigDir?: string): Promise<ClaudeAccount> => {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Geef het account een naam.');
  }
  const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'account';
  const existing = savedAccounts();
  let id = slug;
  for (let i = 2; existing.some((a) => a.id === id); i++) {
    id = `${slug}-${i}`;
  }
  const configDir = rawConfigDir?.trim() ? resolveHome(rawConfigDir.trim()) : path.join(homedir(), `.claude-${id}`);
  if (existing.some((a) => path.resolve(a.configDir) === path.resolve(configDir))) {
    throw new Error(`Er bestaat al een account voor ${configDir}.`);
  }
  await mkdir(configDir, { recursive: true });
  const account: ClaudeAccount = { id, name: trimmed, configDir };
  await writeConfig({ accounts: [...existing, account] });
  return account;
};

export const updateAccount = async (
  id: string,
  options: { name: string; configDir?: string; moveFiles?: boolean },
): Promise<{ account: ClaudeAccount; dirChanged: boolean }> => {
  const trimmed = options.name.trim();
  if (!trimmed) {
    throw new Error('Geef het account een naam.');
  }
  const existing = savedAccounts();
  const current = existing.find((a) => a.id === id);
  if (!current) {
    throw new Error('Account niet gevonden.');
  }
  const fallbackDir = id === DEFAULT_ACCOUNT_ID ? defaultClaudeDir() : path.join(homedir(), `.claude-${id}`);
  const nextDir = options.configDir?.trim() ? resolveHome(options.configDir.trim()) : fallbackDir;
  if (existing.some((a) => a.id !== id && path.resolve(a.configDir) === path.resolve(nextDir))) {
    throw new Error(`Er bestaat al een account voor ${nextDir}.`);
  }
  const dirChanged = path.resolve(current.configDir) !== path.resolve(nextDir);
  if (dirChanged) {
    const activeHelper = helpers.get(id);
    if (activeHelper) {
      helpers.delete(id);
      activeHelper.q.close();
    }
    modelsPromises.delete(id);
    if (options.moveFiles) {
      if (isHomeClaudeDir(current.configDir)) {
        throw new Error('De standaardmap ~/.claude wordt ook door de CLI gebruikt en kan niet worden verplaatst; vink meeverhuizen uit om naar een andere map te verwijzen.');
      }
      const targetEntries = await readdir(nextDir).catch(() => null);
      if (targetEntries && targetEntries.length > 0) {
        throw new Error(`Doelmap ${nextDir} bestaat al en is niet leeg; vink meeverhuizen uit om ernaar te verwijzen.`);
      }
      if (existsSync(current.configDir)) {
        await mkdir(path.dirname(nextDir), { recursive: true });
        if (targetEntries) {
          await rm(nextDir, { recursive: true });
        }
        await rename(current.configDir, nextDir).catch(async (err: NodeJS.ErrnoException) => {
          if (err.code !== 'EXDEV') throw err;
          await cp(current.configDir, nextDir, { recursive: true });
          await rm(current.configDir, { recursive: true, force: true });
        });
      } else {
        await mkdir(nextDir, { recursive: true });
      }
    } else {
      await mkdir(nextDir, { recursive: true });
    }
  }
  const updated: ClaudeAccount = { id, name: trimmed, configDir: nextDir };
  const accounts = existing.map((a) => (a.id === id ? updated : a));
  await writeConfig({ accounts });
  return { account: updated, dirChanged };
};

export const removeAccount = async (id: string): Promise<ClaudeAccount[]> => {
  if (id === DEFAULT_ACCOUNT_ID) {
    throw new Error('Het standaardaccount kan niet worden verwijderd.');
  }
  const config = readConfig();
  const accounts = savedAccounts().filter((a) => a.id !== id);
  const projectAccounts = Object.fromEntries(Object.entries(config.projectAccounts ?? {}).filter(([, acc]) => acc !== id));
  const accountState = { ...(config.accountState ?? {}) };
  delete accountState[id];
  const activeHelper = helpers.get(id);
  if (activeHelper) {
    helpers.delete(id);
    activeHelper.q.close();
  }
  modelsPromises.delete(id);
  await writeConfig({ accounts, projectAccounts, accountState });
  return accounts;
};

export const projectAccount = (cwd: string): string | undefined => {
  const id = readConfig().projectAccounts?.[path.resolve(cwd)];
  return id && savedAccounts().some((a) => a.id === id) ? id : undefined;
};

export const setProjectAccount = async (cwd: string, accountId: string) => {
  const projectAccounts = { ...(readConfig().projectAccounts ?? {}), [path.resolve(cwd)]: accountId };
  await writeConfig({ projectAccounts });
};

const readAccountState = (accountId = DEFAULT_ACCOUNT_ID): AccountState => {
  const config = readConfig();
  const state = config.accountState?.[accountId];
  if (state) {
    return state;
  }
  if (accountId === DEFAULT_ACCOUNT_ID) {
    return {
      model: config.model,
      effort: config.effort,
      advisor: config.advisor,
      mode: config.mode,
      limits: config.limits,
      contextMax: config.contextMax,
      duplicateConnectors: config.duplicateConnectors,
    };
  }
  return {};
};

const writeAccountState = async (accountId: string, update: Partial<AccountState>) => {
  const config = readConfig();
  const next = { ...readAccountState(accountId), ...update };
  const accountState = { ...(config.accountState ?? {}), [accountId]: next };
  await writeConfig({
    accountState,
    ...(accountId === DEFAULT_ACCOUNT_ID ? update : {}),
  });
};

let envQueue: Promise<unknown> = Promise.resolve();

/** Voert SDK-acties op schijf uit met tijdelijk CLAUDE_CONFIG_DIR voor dit account (geserialiseerd tussen tabs). */
export const withClaudeConfigDir = <T>(configDir: string, fn: () => Promise<T>): Promise<T> => {
  const run = envQueue.then(async () => {
    const prev = process.env.CLAUDE_CONFIG_DIR;
    if (isHomeClaudeDir(configDir)) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = configDir;
    }
    try {
      return await fn();
    } finally {
      if (prev === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = prev;
      }
    }
  });
  envQueue = run.catch(() => undefined);
  return run;
};

/** Laatst gekozen model, effort, advisor en permissiemodus; null = de standaard van Claude Code. */
export const savedSettings = (accountId = DEFAULT_ACCOUNT_ID) => {
  const state = readAccountState(accountId);
  const advisor = readAdvisorSync(accountConfigDir(accountId)) ?? state.advisor ?? null;
  return { model: state.model ?? null, effort: state.effort ?? null, mode: state.mode ?? null, advisor };
};

export const saveSettings = (
  { model, effort, mode, advisor }: { model: string | null; effort: Effort | null; mode: Mode | null; advisor: AdvisorModel | null },
  accountId = DEFAULT_ACCOUNT_ID,
) => writeAccountState(accountId, { model, effort, mode, advisor });

/** Open tabbladen, zodat de app ze na een herstart terugzet. */
/** Laatst bekende abonnementslimieten; de SDK meldt ze pas bij de eerste beurt, zo zijn ze direct zichtbaar. */
export const savedLimits = (accountId = DEFAULT_ACCOUNT_ID): Limits => readAccountState(accountId).limits ?? {};
export const saveLimits = (limits: Limits, accountId = DEFAULT_ACCOUNT_ID) => writeAccountState(accountId, { limits });

/** Aantal Gemini-aanroepen van vandaag (de CLI meldt zijn quotum niet) en het dagmaximum; standaard 1000, de gratis Google-login. */
export const savedGeminiUsage = () => ({ usage: readConfig().geminiUsage, cap: readConfig().geminiDailyCap ?? 1000 });
export const saveGeminiUsage = (geminiUsage: { date: string; count: number }) => writeConfig({ geminiUsage });

/** Providers die de gebruiker zelf heeft geactiveerd (door een model ervan te kiezen); alleen die gebruikt de router. */
export const savedProviders = () => readConfig().providers ?? {};
export const saveProviders = (providers: Partial<Record<ProviderId, boolean>>) => writeConfig({ providers });

/** Modellen die `agy models` meldde; de lijst hangt van het account af en wordt opgehaald zodra de gebruiker Antigravity aanzet. */
export const savedAntigravityModels = () => readConfig().antigravityModels ?? [];
export const saveAntigravityModels = (antigravityModels: { slug: string; label: string }[]) => writeConfig({ antigravityModels });

/** Grootte van het contextvenster zoals Claude Code die laatst meldde; om ctx-% van een hervatte sessie te schatten. */
export const savedContextMax = (accountId = DEFAULT_ACCOUNT_ID) => readAccountState(accountId).contextMax;
export const saveContextMax = (contextMax: number, accountId = DEFAULT_ACCOUNT_ID) => writeAccountState(accountId, { contextMax });

/**
 * claude.ai-connectors met dezelfde URL als een MCP-server uit een plugin (bv. "claude.ai Slack" naast plugin:slack).
 * Claude Code houdt er één over; de CLI kiest de plugin, maar via de SDK wint de connector, en die is
 * daar vaak niet ingelogd. Door de connector uit te zetten werkt het in de app zoals in de terminal.
 */
export const duplicateConnectors = (accountId = DEFAULT_ACCOUNT_ID) => readAccountState(accountId).duplicateConnectors ?? [];

const urlOf = (config: unknown) => (config as { url?: string } | undefined)?.url;

/** Bepaalt de dubbele connectors opnieuw (plugin-servers staan er alleen direct na het starten in). */
export const detectDuplicateConnectors = async (accountId = DEFAULT_ACCOUNT_ID) => {
  const { q } = helperQuery(accountId);
  await q.initializationResult();
  const pluginUrls = new Set(
    (await q.mcpServerStatus()).filter((s) => s.name.startsWith('plugin:')).flatMap((s) => urlOf(s.config) ?? []),
  );
  if (pluginUrls.size === 0) {
    return duplicateConnectors(accountId);
  }
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const connectors = (await q.mcpServerStatus()).filter((s) => s.name.startsWith('claude.ai '));
    if (connectors.length > 0) {
      const duplicates = connectors.filter((s) => pluginUrls.has(urlOf(s.config) ?? '')).map((s) => s.name);
      await writeAccountState(accountId, { duplicateConnectors: duplicates });
      return duplicates;
    }
  }
  return duplicateConnectors(accountId);
};

/** Weergave-instellingen (dekking, zijbalk); in de backend omdat de poort, en dus de opslag van het venster, per start wisselt. */
export const savedUi = (): UiSettings => {
  const ui = readConfig().ui;
  return {
    opacity: 100,
    sidebarOpen: true,
    sidebarWidth: 276,
    dockWidth: 460,
    dockSide: 'right',
    thema: 'systeem',
    meldingen: true,
    accent: null,
    speechLanguage: 'nl',
    speechModel: 'base',
    promptSuggestions: true,
    geluid: false,
    kerst: true,
    kerstKleuren: true,
    sneeuw: true,
    shortcuts: {},
    ...ui,
    poppetjeStijl: ui?.poppetjeStijl === 'claude' ? 'claude' : 'broekhuis',
  };
};
export const saveUi = (ui: UiSettings) => writeConfig({ ui });

export const savedTabs = (): SavedTabs => readConfig().tabs ?? { tabs: [], active: 0 };
export const saveTabs = (tabs: SavedTabs) => writeConfig({ tabs });

export const sessionMetaOf = (sessionId: string) => readConfig().sessionMeta?.[sessionId];

export const saveSessionMeta = async (sessionId: string, patch: { title?: string; cwd?: string }) => {
  const all = readConfig().sessionMeta ?? {};
  const prev = all[sessionId] ?? {};
  await writeConfig({ sessionMeta: { ...all, [sessionId]: { ...prev, ...patch } } });
};

export const isWithinRoot = (dir: string) => {
  const resolved = path.resolve(dir);
  return resolved !== root && resolved.startsWith(root + path.sep);
};

// Recente projecten mogen overal staan; verdwenen mappen vallen er vanzelf uit.
export const readRecent = async (): Promise<string[]> => {
  try {
    const dirs = JSON.parse(await readFile(recentFile, 'utf8')) as string[];
    const exists = await Promise.all(dirs.map(isDirectory));
    return dirs.filter((_, i) => exists[i]);
  } catch {
    return [];
  }
};

export const addRecent = async (dir: string): Promise<string[]> => {
  const recent = [dir, ...(await readRecent()).filter((d) => d !== dir)].slice(0, 10);
  await mkdir(configDir, { recursive: true });
  await writeFile(recentFile, JSON.stringify(recent, null, 2));
  return recent;
};

export const isDirectory = async (dir: string) => (await stat(dir).catch(() => null))?.isDirectory() ?? false;

const skipDirs = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', '__pycache__']);
const maxDepth = 3;

/**
 * Projecten onder de standaardmap, als pad relatief aan de standaardmap. Een map met `.git` is een project
 * (daaronder zoeken we niet verder); mappen zonder `.git` zijn groepsmappen waar we dieper in kijken.
 * Staat er geen enkele repo in, dan vallen we terug op de mappen direct onder de standaardmap.
 */
export const listDirs = async () => {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !skipDirs.has(e.name))
        .map(async (e) => {
          const full = path.join(dir, e.name);
          if (existsSync(path.join(full, '.git'))) {
            found.push(path.relative(root, full));
          } else if (depth < maxDepth) {
            await walk(full, depth + 1);
          }
        }),
    );
  };
  await walk(root, 1);
  if (found.length === 0) {
    const entries = await readdir(root, { withFileTypes: true });
    found.push(...entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name));
  }
  return { path: root, dirs: found.sort((a, b) => a.localeCompare(b)) };
};

const canOpen = (dir: string) =>
  access(dir, constants.R_OK | constants.X_OK).then(
    () => true,
    () => false,
  );

export const listFolder = async (dir: string) => {
  const resolved = path.resolve(dir.replace(/^~(?=$|\/)/, homedir()));
  const parent = resolved === path.dirname(resolved) ? null : path.dirname(resolved);
  const all = await readdir(resolved, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return null;
    }
    throw error;
  });
  if (!all) {
    return { path: resolved, parent, dirs: [], error: `Geen toegang tot ${resolved}` };
  }
  const entries = all.filter((e) => !e.name.startsWith('.'));
  const isDir = await Promise.all(entries.map((e) => e.isDirectory() || (e.isSymbolicLink() && isDirectory(path.join(resolved, e.name)))));
  const dirs = await Promise.all(
    entries
      .filter((_, i) => isDir[i])
      .map(async (e) => ({ name: e.name, readable: await canOpen(path.join(resolved, e.name)) })),
  );
  return { path: resolved, parent, dirs: dirs.sort((a, b) => a.name.localeCompare(b.name)) };
};

const claudeProjectsOf = (accountId = DEFAULT_ACCOUNT_ID) => path.join(accountConfigDir(accountId), 'projects');

const projectDirName = (dir: string) => {
  const name = dir.replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length <= 200) {
    return name;
  }
  let hash = 0;
  for (let i = 0; i < dir.length; i++) {
    hash = ((hash << 5) - hash + dir.charCodeAt(i)) | 0;
  }
  return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
};

// Zoals Claude Code zelf een gesprek verhuist bij `cd`: transcript en subagent-map naar de projectmap van de nieuwe
// cwd, plus een `relocated`-regel; listSessions leest de cwd daaruit (anders uit de eerste regel, dus de oude map).
export const moveSession = async (sessionId: string, cwd: string, accountId = DEFAULT_ACCOUNT_ID) => {
  const claudeProjects = claudeProjectsOf(accountId);
  const real = await realpath(cwd);
  const target = path.join(claudeProjects, projectDirName(real));
  const source = (await readdir(claudeProjects).catch(() => []))
    .map((dir) => path.join(claudeProjects, dir))
    .find((dir) => existsSync(path.join(dir, `${sessionId}.jsonl`)));
  if (!source) {
    return;
  }
  if (source !== target) {
    await mkdir(target, { recursive: true });
    await rename(path.join(source, `${sessionId}.jsonl`), path.join(target, `${sessionId}.jsonl`));
    if (existsSync(path.join(source, sessionId))) {
      await rename(path.join(source, sessionId), path.join(target, sessionId));
    }
  }
  await appendFile(path.join(target, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'relocated', sessionId, relocatedCwd: real })}\n`);
};

/** De dichtstbijzijnde map (zelf of erboven) met `.git`; zonder git de map zelf. */
const gitRoot = (dir: string) => {
  for (let d = dir; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.git'))) {
      return d;
    }
    if (d === root || d === path.dirname(d)) {
      return dir;
    }
  }
};

/** Korte naam van een project: relatief aan de standaardmap, of de mapnaam als het daarbuiten staat. */
export const repoName = (dir: string) => {
  const relative = path.relative(root, dir);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : path.basename(dir);
};

// listSessions leest alleen de eerste 64 KB van een transcript; begint het gesprek met een grote afbeelding,
// dan staat de cwd daar niet in. Dan lezen we het bestand zelf tot de eerste cwd.
const cwdFromTranscript = async (file: string) => {
  const lines = createInterface({ input: createReadStream(file) });
  for await (const line of lines) {
    const match = /"cwd":("(?:[^"\\]|\\.)*")/.exec(line);
    if (match) {
      lines.close();
      return JSON.parse(match[1]) as string;
    }
  }
  return undefined;
};

const withCwd = async <T extends { sessionId: string; cwd?: string }>(sessions: T[], accountId = DEFAULT_ACCOUNT_ID) => {
  const missing = sessions.filter((s) => !s.cwd);
  if (missing.length === 0) {
    return sessions;
  }
  const claudeProjects = claudeProjectsOf(accountId);
  const dirs = await readdir(claudeProjects).catch(() => []);
  await Promise.all(
    missing.map(async (s) => {
      const dir = dirs.find((d) => existsSync(path.join(claudeProjects, d, `${s.sessionId}.jsonl`)));
      if (dir) {
        s.cwd = await cwdFromTranscript(path.join(claudeProjects, dir, `${s.sessionId}.jsonl`));
      }
    }),
  );
  return sessions;
};

// Sessies binnen de standaardmap of in een recent geopende map; `repo` is de naam van het project,
// zodat sessies in submappen bij hun repo staan. Bevat naast Claude ook Antigravity-, Codex- en Gemini-gesprekken.
export const allSessions = async (accountId = DEFAULT_ACCOUNT_ID): Promise<SessionSummary[]> => {
  const recent = await readRecent();
  const dirsResult = await listDirs().catch(() => ({ path: root, dirs: [] as string[] }));
  const knownProjectDirs = [...new Set([root, ...recent, ...dirsResult.dirs.map((d) => path.join(root, d))])];
  const known = (dir: string) => {
    const resolved = path.resolve(dir);
    return resolved === root || isWithinRoot(resolved) || recent.some((r) => resolved === r || resolved.startsWith(r + path.sep));
  };
  const meta = readConfig().sessionMeta ?? {};

  const [claudeListed, agyListed, codexListed, geminiListed] = await Promise.all([
    withClaudeConfigDir(accountConfigDir(accountId), () => listSessions({ limit: 500 })).catch(() => []),
    listAntigravitySessions().catch(() => [] as RawProviderSession[]),
    listCodexSessions().catch(() => [] as RawProviderSession[]),
    listGeminiSessions(knownProjectDirs).catch(() => [] as RawProviderSession[]),
  ]);

  const claudeSummaries: SessionSummary[] = (await withCwd(claudeListed, accountId))
    .filter((s) => !s.archived && s.cwd && known(s.cwd))
    .map((s) => ({
      sessionId: s.sessionId,
      title: s.customTitle ?? s.summary,
      lastModified: s.lastModified,
      cwd: s.cwd as string,
      repo: repoName(gitRoot(s.cwd as string)),
      branch: s.gitBranch,
      provider: 'claude',
    }));

  const mapExternal = (list: RawProviderSession[], provider: ProviderId): SessionSummary[] =>
    list
      .map((s) => {
        const override = meta[s.sessionId];
        const cwd = override?.cwd || s.cwd;
        const title = override?.title || s.title;
        return { ...s, cwd, title };
      })
      .filter((s) => s.cwd && known(s.cwd))
      .map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        lastModified: s.lastModified,
        cwd: s.cwd,
        repo: repoName(gitRoot(s.cwd)),
        provider,
      }));

  return [
    ...claudeSummaries,
    ...mapExternal(agyListed, 'antigravity'),
    ...mapExternal(codexListed, 'openai'),
    ...mapExternal(geminiListed, 'gemini'),
  ].sort((a, b) => b.lastModified - a.lastModified);
};

type Helper = { q: Query; ask: (prompt: string) => Promise<SDKResultMessage> };
const helpers = new Map<string, Helper>();

/**
 * Eén doorlopend hulpproces per account voor modellen, connectors en /usage: elk los query() is een nieuw Claude Code-proces
 * dat als sessie telt en alle MCP-servers opnieuw verbindt. Valt het weg, dan start de volgende aanvraag een nieuw.
 */
export const helperQuery = (accountId = DEFAULT_ACCOUNT_ID): Helper => {
  const existing = helpers.get(accountId);
  if (existing) {
    return existing;
  }
  const prompts = new EventEmitter();
  // Nu al luisteren: de SDK leest de prompt pas later, en een eerdere prompt zou anders verloren gaan.
  const incoming = on(prompts, 'prompt');
  // persistSession: false, anders komt elke prompt in een sessie in ~/.claude/projects.
  const q = query({
    prompt: (async function* () {
      for await (const [content] of incoming) {
        yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content } } as SDKUserMessage;
      }
    })(),
    options: { cwd: homedir(), env: claudeEnv(accountConfigDir(accountId)), settingSources: ['user'], persistSession: false },
  });
  // Claude Code beantwoordt prompts op volgorde, dus elk result hoort bij de oudste wachtende aanvraag.
  const waiting: { resolve: (result: SDKResultMessage) => void; reject: (error: Error) => void }[] = [];
  const current: Helper = {
    q,
    ask: (prompt) =>
      new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
        prompts.emit('prompt', prompt);
      }),
  };
  helpers.set(accountId, current);
  void (async () => {
    for await (const message of q) {
      if (message.type === 'result') {
        waiting.shift()?.resolve(message);
      }
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      if (helpers.get(accountId) === current) {
        helpers.delete(accountId);
      }
      for (const w of waiting.splice(0)) {
        w.reject(new Error('Hulpproces van Claude Code is gestopt.'));
      }
    });
  return current;
};

const modelsPromises = new Map<string, Promise<ModelOption[]>>();
export const availableModels = (accountId = DEFAULT_ACCOUNT_ID) => {
  let promise = modelsPromises.get(accountId);
  if (!promise) {
    promise = (async () =>
      (await helperQuery(accountId).q.supportedModels()).map((m) => ({
        value: m.value,
        label: m.displayName,
        efforts: m.supportedEffortLevels ?? [],
      })))().catch(() => {
      modelsPromises.delete(accountId);
      return [];
    });
    modelsPromises.set(accountId, promise);
  }
  return promise;
};
