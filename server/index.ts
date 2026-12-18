import fastifyStatic from '@fastify/static';
import { getSessionMessages, getSubagentMessages, listSubagents, renameSession } from '@anthropic-ai/claude-agent-sdk';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { AUTO_MODEL, type ClientEvent, type ModelOption, type ServerEvent, type Settings } from '../shared/protocol.js';
import { changeRule, readAutoCompact, readChromeEnabledSync, readConfig, saveAdvisor, saveAutoCompact, saveChromeEnabled, saveMemory } from './config.js';
import { historyItems, lastContextTokens } from './mapMessages.js';
import {
  accountById,
  accountConfigDir,
  addAccount,
  addRecent,
  allSessions,
  availableModels,
  DEFAULT_ACCOUNT_ID,
  detectDuplicateConnectors,
  getRoot,
  isDirectory,
  listDirs,
  listFolder,
  moveSession,
  projectAccount,
  readRecent,
  removeAccount,
  savedAccounts,
  savedContextMax,
  savedSettings,
  savedTabs,
  savedUi,
  saveSessionMeta,
  saveSettings,
  saveTabs,
  saveUi,
  setProjectAccount,
  setRoot,
  updateAccount,
  withClaudeConfigDir,
} from './projects.js';
import { Conversation, parseExternalSessionId } from './conversation.js';
import { pickerModels, providerOf } from './providers/catalog.js';
import { providerLimits, refreshAntigravityUsage } from './providers/limits.js';
import { discoverAntigravityModels, loadAntigravityHistory, loadAntigravitySubagent } from './providers/antigravity.js';
import { loadCodexHistory } from './providers/codex.js';
import type { TurnRecord } from './providers/external.js';
import { loadGeminiHistory } from './providers/gemini.js';
import { blockProvider, providerStatuses, setProviderEnabled, unblockProvider } from './providers/status.js';
import { getLastLimits, setLastLimits } from './session.js';
import { fetchUsage, limitsFromReport } from './usage.js';
import { authLogout, authStatus, cancelLogin, runShell, sendLoginCode, startLogin, terminalAvailable, Terminals } from './terminal.js';

// Usage via /usage (geen tokens): direct bij het starten, zodat de statusbalk meteen gevuld is, daarna elke 5 minuten en bij
// het openen van het Usage-venster. Tijdens een chat komen de limieten live binnen via rate_limit_event.
type ConnectionHandle = {
  accountId: () => string;
  reloadAccount: (dirChanged: boolean) => Promise<void>;
  resetIdleSession: () => void;
};
const connections = new Map<(event: ServerEvent) => void, ConnectionHandle>();
const refreshUsage = async (accountId = DEFAULT_ACCOUNT_ID) => {
  const report = await fetchUsage(accountId).catch(() => null);
  if (report) {
    setLastLimits(limitsFromReport(report), accountId);
    const limits = getLastLimits(accountId);
    for (const [send, handle] of connections) {
      if (handle.accountId() === accountId) {
        send({ type: 'usage_report', report });
        send({ type: 'limits', limits });
      }
    }
  }
  return report;
};

const refreshProviders = async () => {
  const event: ServerEvent = { type: 'providers', providers: await providerStatuses(), providerLimits: await providerLimits() };
  for (const send of connections.keys()) {
    send(event);
  }
};

const refreshModels = async () => {
  for (const [send, handle] of connections) {
    send({ type: 'models', models: await allModels(handle.accountId()) });
  }
};

const allModels = async (accountId = DEFAULT_ACCOUNT_ID): Promise<ModelOption[]> => {
  const installed = new Set((await providerStatuses()).filter((s) => s.installed).map((s) => s.id));
  return [
    { value: AUTO_MODEL, label: 'Auto (kiest model en effort)', efforts: [] },
    ...(await availableModels(accountId)),
    ...(await pickerModels()).filter((m) => m.provider && installed.has(m.provider)),
  ];
};

// Nooit via een API-key afrekenen: de SDK valt dan terug op het abonnement van `claude login`.
const apiKeyPresent = Boolean(process.env.ANTHROPIC_API_KEY);
delete process.env.ANTHROPIC_API_KEY;

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4317);
const STARTED_BY_APP = process.env.CLAUDE_UI_PARENT === '1';
// Alleen voor deze backend bedoeld: niet doorgeven aan Claude's tools en de terminal (anders krijgt bv. `make up` PORT=0).
delete process.env.PORT;
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.CLAUDE_UI_PARENT;

// Pas na het opschonen van process.env: het hulpproces neemt die env over en blijft de hele levensduur draaien.
void refreshUsage();
void detectDuplicateConnectors().catch(() => undefined);
setInterval(() => void refreshUsage(), 5 * 60 * 1000);
// Limieten van Codex staan in zijn eigen logbestanden en Gemini wordt zelf geteld: goedkoop om vaak te lezen.
setInterval(() => void refreshProviders(), 60 * 1000);

const DEV = process.env.CLAUDE_UI_DEV === '1';
const VITE_PORT = Number(process.env.VITE_PORT ?? 5173);

const allowedOrigins = new Set<string>();
const allowPort = (port: number) => {
  allowedOrigins.add(`http://127.0.0.1:${port}`);
  allowedOrigins.add(`http://localhost:${port}`);
};
if (DEV) {
  allowPort(VITE_PORT);
}

const app = Fastify();
const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
if (!DEV && existsSync(webDir)) {
  await app.register(fastifyStatic, { root: webDir });
}
app.get('/health', async () => ({ ok: true }));

const handleConnection = async (ws: WebSocket) => {
  let cwd: string | null = null;
  let resumeId: string | null = null;
  let resumedTurns: TurnRecord[] = [];
  let session: Conversation | null = null;
  let accountId = DEFAULT_ACCOUNT_ID;
  let explicitAccount = false;
  let settings: Settings = savedSettings(accountId);

  const send = (event: ServerEvent) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  };

  const sendSessions = async () => {
    const sessions = await allSessions(accountId);
    send({ type: 'sessions', sessions });
    for (const [broadcast, handle] of connections) {
      if (broadcast !== send && handle.accountId() === accountId) {
        broadcast({ type: 'sessions', sessions });
      }
    }
  };

  const switchAccount = async (nextId: string, persistForProject = false) => {
    const target = accountById(nextId).id;
    const changed = target !== accountId;
    accountId = target;
    if (persistForProject && cwd) {
      await setProjectAccount(cwd, accountId);
    }
    if (!changed) {
      return;
    }
    closeSession();
    resumeId = null;
    resumedTurns = [];
    settings = savedSettings(accountId);
    const claudeDir = accountConfigDir(accountId);
    send({ type: 'accounts', accounts: savedAccounts(), accountId });
    send({ type: 'settings', ...settings });
    send({ type: 'limits', limits: getLastLimits(accountId) });
    send({ type: 'auto_compact', autoCompact: await readAutoCompact(claudeDir) });
    send({ type: 'chrome', enabled: readChromeEnabledSync(claudeDir) });
    send({ type: 'models', models: await allModels(accountId) });
    await sendSessions();
    void refreshUsage(accountId);
    void detectDuplicateConnectors(accountId).catch(() => undefined);
  };

  const openProject = async (input: string) => {
    const dir = path.resolve(input.trim().replace(/^~(?=$|\/)/, homedir()));
    if (!(await isDirectory(dir))) {
      send({ type: 'error', message: `Map bestaat niet: ${dir}` });
      return false;
    }
    closeSession();
    cwd = dir;
    resumeId = null;
    resumedTurns = [];
    const bound = projectAccount(cwd);
    if (bound && !explicitAccount && bound !== accountId) {
      await switchAccount(bound, false);
    } else {
      settings = savedSettings(accountId);
      send({ type: 'settings', ...settings });
    }
    send({ type: 'project', cwd, recent: await addRecent(cwd) });
    return true;
  };

  // Start de Claude-sessie als die er nog niet is (ook zonder bericht, bv. voor de MCP-status).
  const ensureSession = () => {
    if (!cwd) {
      send({ type: 'error', message: 'Kies eerst een project.' });
      return null;
    }
    if (!session) {
      const current: Conversation = new Conversation(
        cwd,
        resumeId,
        settings,
        send,
        () => {
          resumeId = current.sessionId;
          void sendSessions();
        },
        accountId,
        resumedTurns,
      );
      session = current;
    }
    return session;
  };

  const terminals = new Terminals(send);

  const closeSession = () => {
    session?.close();
    session = null;
  };

  const resumeSession = async (sessionId: string, dir: string) => {
    closeSession();
    resumeId = sessionId;
    const ext = parseExternalSessionId(sessionId);
    if (ext) {
      const loaded =
        ext.provider === 'antigravity'
          ? await loadAntigravityHistory(ext.rawId)
          : ext.provider === 'openai'
            ? await loadCodexHistory(ext.rawId)
            : await loadGeminiHistory(ext.rawId);
      resumedTurns = loaded.turns;
      send({ type: 'history', sessionId, items: loaded.items });
      if (loaded.contextTokens) {
        const max = loaded.maxTokens ?? 1_000_000;
        const percentage = Math.min(100, Math.round((loaded.contextTokens / max) * 100));
        send({ type: 'context', percentage, totalTokens: loaded.contextTokens, maxTokens: max });
      }
      if (settings.model !== AUTO_MODEL) {
        const models = await allModels(accountId);
        const exact = loaded.model ? models.find((m) => m.value === loaded.model) : undefined;
        const fallback = providerOf(settings.model ?? '') !== ext.provider ? models.find((m) => m.provider === ext.provider) : undefined;
        const chosen = exact ?? fallback;
        if (chosen && (chosen.value !== settings.model || (loaded.effort && loaded.effort !== settings.effort))) {
          settings = {
            ...settings,
            model: chosen.value,
            ...(loaded.effort && chosen.efforts.includes(loaded.effort) ? { effort: loaded.effort } : {}),
          };
          send({ type: 'settings', ...settings });
        }
      }
      return;
    }

    const messages = await withClaudeConfigDir(accountConfigDir(accountId), () => getSessionMessages(sessionId, { dir }));
    const items = historyItems(messages);
    resumedTurns = items.flatMap((item): TurnRecord[] =>
      item.kind === 'user' && item.text
        ? [{ role: 'user', provider: 'claude', text: item.text }]
        : item.kind === 'assistant' && item.text
          ? [{ role: 'assistant', provider: 'claude', text: item.text }]
          : [],
    );
    send({ type: 'history', sessionId, items });
    if (settings.model !== AUTO_MODEL && providerOf(settings.model ?? '') !== 'claude') {
      const saved = savedSettings(accountId);
      const claudeDefault = saved.model && providerOf(saved.model) === 'claude' ? saved.model : null;
      settings = { ...settings, model: claudeDefault };
      send({ type: 'settings', ...settings });
    }
    const tokens = lastContextTokens(messages);
    // Zonder bekend vensterformaat: meer dan 200k tokens kan alleen in een venster van 1M.
    const max = savedContextMax(accountId) ?? (tokens > 200_000 ? 1_000_000 : 200_000);
    if (tokens) {
      const percentage = Math.min(100, Math.round((tokens / max) * 100));
      send({ type: 'context', percentage, totalTokens: tokens, maxTokens: max });
    }
  };

  const handle = async (event: ClientEvent) => {
    switch (event.type) {
      case 'set_root':
        await setRoot(event.path);
        send({ type: 'root', root: getRoot(), recent: await readRecent() });
        send({ type: 'dirs', ...(await listDirs()) });
        send({ type: 'folder', ...(await listFolder(getRoot())) });
        await sendSessions();
        return;
      case 'list_dirs':
        send({ type: 'dirs', ...(await listDirs()) });
        return;
      case 'list_folder':
        send({ type: 'folder', ...(await listFolder(event.path ?? getRoot())) });
        return;
      case 'open_project':
        await openProject(event.cwd);
        return;
      case 'new_session':
        closeSession();
        resumeId = null;
        resumedTurns = [];
        settings = savedSettings(accountId);
        send({ type: 'settings', ...settings });
        return;
      case 'resume_session':
        if (event.cwd !== cwd && !(await openProject(event.cwd))) {
          return;
        }
        await resumeSession(event.sessionId, event.cwd);
        return;
      case 'move_session':
        if (!(await openProject(event.cwd))) {
          return;
        }
        if (parseExternalSessionId(event.sessionId)) {
          await saveSessionMeta(event.sessionId, { cwd: cwd as string });
        } else {
          await moveSession(event.sessionId, cwd as string, accountId);
        }
        await resumeSession(event.sessionId, cwd as string);
        await sendSessions();
        return;
      case 'rename_session':
        if (parseExternalSessionId(event.sessionId)) {
          await saveSessionMeta(event.sessionId, { title: event.title });
        } else {
          await withClaudeConfigDir(accountConfigDir(accountId), () => renameSession(event.sessionId, event.title));
          if (session?.sessionId === event.sessionId) {
            await session.rename(event.title);
          }
        }
        await sendSessions();
        return;
      case 'send':
        await ensureSession()?.push(event.text, event.attachments, event.force);
        return;
      case 'manage': {
        const current = ensureSession();
        if (current) {
          send({ type: 'manage', ...(await current.manage()) });
        }
        return;
      }
      case 'config':
      case 'save_memory':
      case 'permission_rule':
        if (!cwd) {
          send({ type: 'error', message: 'Kies eerst een project.' });
          return;
        }
        const claudeDir = accountConfigDir(accountId);
        try {
          if (event.type === 'save_memory') {
            await saveMemory(cwd, event.path, event.content, claudeDir);
          } else if (event.type === 'permission_rule') {
            await changeRule(cwd, event.scope, event.list, event.rule.trim(), event.remove, claudeDir);
          }
        } catch (error) {
          send({ type: 'error', message: (error as Error).message });
        }
        send({ type: 'config', ...(await readConfig(cwd, claudeDir)) });
        return;
      case 'mcp_toggle':
        await ensureSession()?.toggleMcp(event.name, event.enabled);
        send({ type: 'manage', ...(await (session as Conversation).manage()) });
        return;
      case 'mcp_reconnect':
        // Na een login worden alle wachtende servers tegelijk opnieuw verbonden; een mislukte poging
        // staat dan al als status in het beheerpaneel en hoeft geen losse melding te geven.
        await ensureSession()
          ?.reconnectMcp(event.name)
          .catch((error: unknown) => {
            if (!event.quiet) {
              throw error;
            }
          });
        send({ type: 'manage', ...(await (session as Conversation).manage()) });
        return;
      case 'subagent': {
        // Zoek de subagent die door deze Agent-tool is gestart en stuur zijn gesprek.
        const live = session?.subagentChat(event.toolUseId);
        if (live) {
          send({ type: 'subagent', toolUseId: event.toolUseId, items: live, live: true });
          return;
        }
        const sessionId = session?.sessionId ?? resumeId;
        if (!cwd || !sessionId) {
          send({ type: 'subagent', toolUseId: event.toolUseId, items: [] });
          return;
        }
        const ext = parseExternalSessionId(sessionId);
        if (ext) {
          const items = ext.provider === 'antigravity' ? await loadAntigravitySubagent(ext.rawId, event.toolUseId) : [];
          send({ type: 'subagent', toolUseId: event.toolUseId, items });
          return;
        }
        const claudeDir = accountConfigDir(accountId);
        for (const agentId of await withClaudeConfigDir(claudeDir, () => listSubagents(sessionId, { dir: cwd as string }))) {
          const messages = await withClaudeConfigDir(claudeDir, () => getSubagentMessages(sessionId, agentId, { dir: cwd as string }));
          if (messages[0]?.parent_tool_use_id === event.toolUseId) {
            send({ type: 'subagent', toolUseId: event.toolUseId, items: historyItems(messages, true) });
            return;
          }
        }
        send({ type: 'subagent', toolUseId: event.toolUseId, items: [] });
        return;
      }
      case 'usage': {
        refreshAntigravityUsage();
        const [report] = await Promise.all([refreshUsage(accountId), refreshProviders()]);
        if (!report) {
          send({ type: 'error', message: 'Usage ophalen mislukt.' });
        }
        return;
      }
      case 'auth_status': {
        const target = accountById(event.accountId ?? accountId).id;
        send({ type: 'auth_status', accountId: target, status: await authStatus(accountConfigDir(target)) });
        return;
      }
      case 'auth_login': {
        const target = accountById(event.accountId ?? accountId).id;
        startLogin(send, event, accountConfigDir(target));
        return;
      }
      case 'auth_code':
        sendLoginCode(event.code.trim());
        return;
      case 'auth_cancel':
        cancelLogin();
        return;
      case 'auth_logout': {
        const target = accountById(event.accountId ?? accountId).id;
        await authLogout(accountConfigDir(target));
        send({ type: 'auth_status', accountId: target, status: await authStatus(accountConfigDir(target)) });
        return;
      }
      case 'stop_task':
        await session?.stopTask(event.taskId);
        return;
      case 'task_output':
        if (session) {
          send({ type: 'task_output', taskId: event.taskId, output: await session.taskOutput(event.taskId) });
        }
        return;
      case 'set_model':
        settings.model = event.model;
        await session?.setModel(event.model);
        await saveSettings(settings, accountId);
        send({ type: 'settings', ...settings });
        return;
      case 'set_effort':
        settings.effort = event.effort;
        await session?.setEffort(event.effort);
        await saveSettings(settings, accountId);
        send({ type: 'settings', ...settings });
        return;
      case 'set_advisor':
        settings.advisor = await saveAdvisor(event.advisor, accountConfigDir(accountId));
        await session?.setAdvisor(settings.advisor);
        await saveSettings(settings, accountId);
        send({ type: 'settings', ...settings });
        return;
      case 'set_provider':
        await setProviderEnabled(event.provider, event.enabled);
        if (event.provider === 'antigravity' && event.enabled) {
          // De modellen hangen van het account af en staan pas na inloggen te lezen: nu ophalen.
          const found = await discoverAntigravityModels();
          if (found.ok) {
            unblockProvider('antigravity');
          } else {
            blockProvider('antigravity', found.message);
            send({ type: 'notice', message: `Antigravity: ${found.message}` });
          }
        }
        await refreshProviders();
        await refreshModels();
        return;
      case 'set_account':
        explicitAccount = true;
        await switchAccount(event.accountId, true);
        return;
      case 'add_account': {
        const added = await addAccount(event.name, event.configDir);
        const accounts = savedAccounts();
        for (const [broadcast, handle] of connections) {
          broadcast({ type: 'accounts', accounts, accountId: handle.accountId() });
        }
        send({ type: 'notice', message: `Account "${added.name}" toegevoegd (${added.configDir}).` });
        return;
      }
      case 'update_account': {
        const { account, dirChanged } = await updateAccount(event.accountId, {
          name: event.name,
          configDir: event.configDir,
          moveFiles: event.moveFiles,
        });
        const accounts = savedAccounts();
        for (const [broadcast, handle] of connections) {
          broadcast({ type: 'accounts', accounts, accountId: handle.accountId() });
          if (handle.accountId() === account.id) {
            await handle.reloadAccount(dirChanged);
          }
        }
        send({
          type: 'notice',
          message: dirChanged ? `Account "${account.name}" bijgewerkt (${account.configDir}).` : `Account hernoemd naar "${account.name}".`,
        });
        return;
      }
      case 'remove_account': {
        const accounts = await removeAccount(event.accountId);
        if (accountId === event.accountId) {
          await switchAccount(DEFAULT_ACCOUNT_ID, false);
        }
        for (const [broadcast, handle] of connections) {
          const current = accounts.some((a) => a.id === handle.accountId()) ? handle.accountId() : DEFAULT_ACCOUNT_ID;
          broadcast({ type: 'accounts', accounts, accountId: current });
        }
        return;
      }
      case 'set_auto_compact': {
        const autoCompact = await saveAutoCompact({ enabled: event.enabled, window: event.window }, accountConfigDir(accountId));
        await session?.setAutoCompactEnabled(autoCompact.enabled);
        for (const [broadcast, handle] of connections) {
          if (handle.accountId() === accountId) {
            handle.resetIdleSession();
            broadcast({ type: 'auto_compact', autoCompact });
          }
        }
        return;
      }
      case 'set_chrome': {
        const enabled = await saveChromeEnabled(event.enabled, accountConfigDir(accountId));
        for (const [broadcast, handle] of connections) {
          if (handle.accountId() === accountId) {
            handle.resetIdleSession();
            broadcast({ type: 'chrome', enabled });
          }
        }
        return;
      }
      case 'set_mode':
        settings.mode = event.mode;
        await session?.setMode(event.mode);
        await saveSettings(settings, accountId);
        send({ type: 'settings', ...settings });
        return;
      case 'save_ui':
        await saveUi({ opacity: event.opacity, sidebarOpen: event.sidebarOpen, sidebarWidth: event.sidebarWidth, dockWidth: event.dockWidth, dockSide: event.dockSide, thema: event.thema, meldingen: event.meldingen, accent: event.accent, speechLanguage: event.speechLanguage, speechModel: event.speechModel, promptSuggestions: event.promptSuggestions, geluid: event.geluid, kerst: event.kerst, kerstKleuren: event.kerstKleuren, sneeuw: event.sneeuw, poppetjeStijl: event.poppetjeStijl === 'claude' ? 'claude' : 'broekhuis', shortcuts: event.shortcuts });
        return;
      case 'question_response':
        session?.answerQuestion(event.id, event.answers, event.chat);
        return;
      case 'shell': {
        if (!cwd) {
          send({ type: 'error', message: 'Kies eerst een project.' });
          return;
        }
        const result = await runShell(cwd, event.command);
        ensureSession()?.addShellContext(event.command, result.output, result.exitCode);
        send({ type: 'shell_result', id: event.id, command: event.command, ...result });
        return;
      }
      case 'pty_start':
        terminals.start(event.id, cwd ?? homedir(), event.cols, event.rows, event.args, event.shell, accountConfigDir(accountId));
        return;
      case 'read_image': {
        // Afbeelding voor in de chat (Ctrl+klik op een pad); relatief aan de projectmap.
        const filePath = path.resolve(cwd ?? homedir(), event.path.replace(/^~(?=$|\/)/, homedir()).replace(/:\d+(:\d+)?$/, ''));
        const type = IMAGE_TYPES[path.extname(filePath).toLowerCase()];
        const data = type ? await readFile(filePath).catch(() => null) : null;
        send({
          type: 'image',
          id: event.id,
          path: filePath,
          dataUrl: data && data.length <= 15 * 1024 * 1024 ? `data:${type};base64,${data.toString('base64')}` : null,
          error: !type ? 'Geen afbeelding' : !data ? 'Bestand niet gevonden' : data.length > 15 * 1024 * 1024 ? 'Afbeelding te groot' : undefined,
        });
        return;
      }
      case 'pty_input':
        terminals.input(event.id, event.data);
        return;
      case 'pty_resize':
        terminals.resize(event.id, event.cols, event.rows);
        return;
      case 'pty_kill':
        terminals.kill(event.id);
        return;
      case 'save_tabs':
        await saveTabs({ tabs: event.tabs, active: event.active });
        return;
      case 'interrupt':
        await session?.interrupt();
        return;
      case 'permission_response':
        session?.respond(event.id, event.decision);
        return;
      case 'peer_result':
        session?.peerResult(event.id, event.ok, event.text);
        return;
    }
  };

  ws.on('message', (raw) => {
    handle(JSON.parse(String(raw)) as ClientEvent).catch((error: unknown) =>
      send({ type: 'error', message: error instanceof Error ? error.message : String(error) }),
    );
  });
  connections.set(send, {
    accountId: () => accountId,
    resetIdleSession: () => {
      if (session && !session.isBusy) {
        resumeId = session.sessionId;
        closeSession();
      }
    },
    reloadAccount: async (dirChanged) => {
      if (!dirChanged) {
        return;
      }
      closeSession();
      resumeId = null;
      settings = savedSettings(accountId);
      const claudeDir = accountConfigDir(accountId);
      send({ type: 'settings', ...settings });
      send({ type: 'limits', limits: getLastLimits(accountId) });
      send({ type: 'auto_compact', autoCompact: await readAutoCompact(claudeDir) });
      send({ type: 'chrome', enabled: readChromeEnabledSync(claudeDir) });
      send({ type: 'models', models: await allModels(accountId) });
      await sendSessions();
      void refreshUsage(accountId);
      void detectDuplicateConnectors(accountId).catch(() => undefined);
    },
  });
  ws.on('close', () => connections.delete(send));
  ws.on('close', closeSession);
  ws.on('close', () => terminals.closeAll());
  ws.on('close', () => cancelLogin(send));

  const initialClaudeDir = accountConfigDir(accountId);
  send({
    type: 'hello',
    apiKeyPresent,
    recent: await readRecent(),
    root: getRoot(),
    models: await allModels(accountId),
    limits: getLastLimits(accountId),
    providers: await providerStatuses(),
    providerLimits: await providerLimits(),
    tabs: savedTabs(),
    ui: savedUi(),
    autoCompact: await readAutoCompact(initialClaudeDir),
    chrome: readChromeEnabledSync(initialClaudeDir),
    accounts: savedAccounts(),
    accountId,
    terminal: terminalAvailable,
  });
  send({ type: 'settings', ...settings });
  await sendSessions();
};

const wss = new WebSocketServer({ noServer: true, maxPayload: 120 * 1024 * 1024 });
app.server.on('upgrade', (request, socket, head) => {
  const origin = request.headers.origin ?? '';
  if (request.url !== '/ws' || !allowedOrigins.has(origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => void handleConnection(ws));
});

await app.listen({ host: HOST, port: PORT });
const address = app.server.address();
const port = typeof address === 'object' && address ? address.port : PORT;
allowPort(port);
// De Electron-app leest deze regel om te weten waar hij moet verbinden (PORT=0 kiest een vrije poort).
console.log(`CLAUDE_UI_PORT=${port}`);
console.log(`claude-ui luistert op http://${HOST}:${port}${apiKeyPresent ? ' (ANTHROPIC_API_KEY genegeerd)' : ''}`);

// Gestart door de app: stoppen zodra de app (en daarmee onze stdin) weg is, ook via wsl.exe.
if (STARTED_BY_APP) {
  process.stdin.resume();
  process.stdin.on('close', () => process.exit(0));
  process.stdin.on('end', () => process.exit(0));
}
