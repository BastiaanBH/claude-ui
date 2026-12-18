import type { AdvisorModel, Attachment, Effort, Mode, ProviderId, ServerEvent, Settings } from '../shared/protocol.js';
import { AUTO_MODEL } from '../shared/protocol.js';
import { defaultPermissionMode } from './config.js';
import { accountConfigDir, DEFAULT_ACCOUNT_ID, saveSessionMeta, sessionMetaOf } from './projects.js';
import { PROVIDER_LABELS, modelOf, providerOf } from './providers/catalog.js';
import { AntigravitySession } from './providers/antigravity.js';
import { CodexSession } from './providers/codex.js';
import type { ExternalSession, TurnRecord } from './providers/external.js';
import { GeminiSession } from './providers/gemini.js';
import { claudeLimits, providerLimits, refreshAntigravityUsage } from './providers/limits.js';
import { chooseRoute, classify, limitsRecord, type Route } from './providers/router.js';
import { availableProviders, blockProvider, enableProvider, providerStatuses, unblockProvider } from './providers/status.js';
import { ClaudeSession } from './session.js';

type Send = (event: ServerEvent) => void;
type Turn = TurnRecord;

export const parseExternalSessionId = (
  sessionId: string | null,
): { provider: Exclude<ProviderId, 'claude'>; rawId: string } | null => {
  if (!sessionId) return null;
  if (sessionId.startsWith('antigravity:')) return { provider: 'antigravity', rawId: sessionId.slice('antigravity:'.length) };
  if (sessionId.startsWith('openai:')) return { provider: 'openai', rawId: sessionId.slice('openai:'.length) };
  if (sessionId.startsWith('gemini:')) return { provider: 'gemini', rawId: sessionId.slice('gemini:'.length) };
  return null;
};

const MAX_TURN_CHARS = 4000;
const MAX_HISTORY_CHARS = 20000;

const who = (turn: Turn) => (turn.role === 'user' ? 'Gebruiker' : PROVIDER_LABELS[turn.provider]);

/**
 * Eén gesprek in een tab, over meerdere providers heen. Claude draait via de Agent SDK (ClaudeSession); Codex en Gemini via hun
 * CLI. Elke provider heeft zijn eigen sessie, dus wat een andere provider zei gaat als tekst mee in de prompt (`handoff`).
 */
export class Conversation {
  private readonly claude: ClaudeSession;
  private readonly externals: Partial<Record<ProviderId, ExternalSession>> = {};
  private readonly turns: Turn[] = [];
  /** Per provider: hoeveel beurten hij al kent. */
  private readonly seen: Record<ProviderId, number> = { claude: 0, openai: 0, gemini: 0, antigravity: 0 };
  private assistantText = '';
  private activeProvider: ProviderId = 'claude';
  private externalBusy: Promise<void> = Promise.resolve();
  private externalRunning = false;
  private shellContext: string[] = [];
  private claudeModel: string | null = null;
  private claudeEffort: Effort | null = null;
  private lastRoute: { provider: ProviderId; model: string; effort: Effort | null } | undefined;
  private externalSessionId: string | null = null;

  constructor(
    private readonly cwd: string,
    resume: string | null,
    private readonly settings: Settings,
    private readonly send: Send,
    private readonly onTurnDone: () => void,
    private readonly accountId = DEFAULT_ACCOUNT_ID,
    initialTurns: TurnRecord[] = [],
  ) {
    const ext = parseExternalSessionId(resume);
    this.turns.push(...initialTurns);
    if (ext) {
      this.externalSessionId = ext.provider === 'gemini' && ext.rawId.startsWith('cli:') ? null : resume;
      if (ext.provider === 'antigravity') {
        this.externals.antigravity = new AntigravitySession(this.tap, ext.rawId);
        this.seen.antigravity = this.turns.length;
      } else if (ext.provider === 'openai') {
        this.externals.openai = new CodexSession(this.tap, ext.rawId);
        this.seen.openai = this.turns.length;
      } else if (ext.provider === 'gemini') {
        this.externals.gemini = new GeminiSession(this.tap, ext.rawId.startsWith('cli:') ? null : ext.rawId);
      }
    } else if (resume) {
      this.seen.claude = this.turns.length;
    }

    this.claude = new ClaudeSession(
      cwd,
      ext ? null : resume,
      settings,
      (event) => {
        if (event.type === 'text_delta') {
          this.assistantText += event.text;
        }
        send(event);
      },
      () => {
        this.finishTurn('claude');
        onTurnDone();
      },
      accountId,
    );
  }

  get sessionId() {
    return this.claude.sessionId ?? this.externalSessionId;
  }

  get isBusy() {
    return this.externalRunning || this.claude.isBusy;
  }

  private finishTurn(provider: ProviderId) {
    if (this.assistantText.trim()) {
      this.turns.push({ role: 'assistant', provider, text: this.assistantText.trim() });
    }
    this.assistantText = '';
    this.seen[provider] = this.turns.length;
  }

  /** Wat andere providers in dit gesprek hebben gezegd en deze provider nog niet kent; Gemini heeft geen sessie en krijgt alles. */
  private handoff(provider: ProviderId) {
    const missing = this.turns.slice(provider === 'gemini' ? 0 : this.seen[provider]).filter((t) => provider === 'gemini' || t.provider !== provider);
    if (missing.length === 0) {
      return '';
    }
    const lines: string[] = [];
    let size = 0;
    for (const turn of [...missing].reverse()) {
      const line = `${who(turn)}: ${turn.text.length > MAX_TURN_CHARS ? `${turn.text.slice(0, MAX_TURN_CHARS)}…` : turn.text}`;
      if (size + line.length > MAX_HISTORY_CHARS) {
        lines.push('(oudere beurten weggelaten)');
        break;
      }
      size += line.length;
      lines.push(line);
    }
    return `<eerder-in-dit-gesprek>\n${lines.reverse().join('\n\n')}\n</eerder-in-dit-gesprek>\n\n`;
  }

  private async autoRoute(text: string, attachments: Attachment[], exclude: Set<ProviderId>): Promise<Route | null> {
    const available = await availableProviders();
    const others = await providerLimits();
    for (const id of exclude) {
      available.delete(id);
    }
    const mode = this.settings.mode ?? (await defaultPermissionMode(this.cwd, accountConfigDir(this.accountId)));
    return chooseRoute({
      task: classify(text, attachments, mode),
      mode,
      hasImages: attachments.some((a) => a.kind === 'image'),
      available,
      limits: limitsRecord(claudeLimits(this.accountId), others),
      antigravityGroups: others.antigravityGroups,
      previous: this.lastRoute,
    });
  }

  private announce(route: Route) {
    const { candidate, effort } = route;
    const changed = !this.lastRoute || this.lastRoute.provider !== candidate.provider || this.lastRoute.model !== candidate.model || this.lastRoute.effort !== effort;
    this.lastRoute = { provider: candidate.provider, model: candidate.model, effort };
    if (changed) {
      this.send({ type: 'marker', text: `Auto: ${candidate.label}${effort ? ` · ${effort}` : ''} (${PROVIDER_LABELS[candidate.provider]}; ${route.reason})` });
    }
  }

  async push(text: string, attachments: Attachment[], force = false) {
    const context = this.shellContext.splice(0).join('\n');
    const full = context ? `${context}\n\n${text}` : text;
    const exclude = new Set<ProviderId>();
    for (;;) {
      let route: Route | null;
      if (this.settings.model === AUTO_MODEL) {
        route = await this.autoRoute(text, attachments, exclude);
        if (!route) {
          this.send({ type: 'error', message: 'Geen provider beschikbaar voor dit bericht: ze staan uit (Instellingen), zijn niet ingelogd of zitten aan hun limiet.' });
          this.send({ type: 'running', running: false });
          return;
        }
        this.announce(route);
      } else {
        const model = this.settings.model ?? '';
        route = { candidate: { provider: providerOf(model), model: modelOf(model), value: model, label: modelOf(model), tier: 'standard', efforts: [] }, effort: this.settings.effort, reason: '' };
      }
      const { provider } = route.candidate;
      // Vóór het toevoegen van deze beurt: Gemini krijgt de hele geschiedenis, en het bericht zelf staat al in `full`.
      const prompt = `${this.handoff(provider)}${full}`;
      this.turns.push({ role: 'user', provider, text });
      if (provider === 'claude') {
        await this.pushClaude(prompt, attachments, force, route);
        return;
      }
      if ((await this.runExternal(route, prompt, attachments, force)) === 'done') {
        return;
      }
      this.turns.pop();
      exclude.add(provider);
    }
  }

  private async pushClaude(text: string, attachments: Attachment[], force: boolean, route: Route) {
    const { candidate, effort } = route;
    if (this.settings.model === AUTO_MODEL) {
      if (this.claudeModel !== candidate.model) {
        await this.claude.setModel(candidate.model);
        this.claudeModel = candidate.model;
      }
      if (effort && this.claudeEffort !== effort) {
        await this.claude.setEffort(effort);
        this.claudeEffort = effort;
      }
    }
    this.activeProvider = 'claude';
    await this.claude.push(text, attachments, force);
  }

  /** 'retry': deze provider is uitgevallen voordat er iets te zien was; de router mag een andere kiezen. */
  private async runExternal(route: Route, text: string, attachments: Attachment[], force: boolean): Promise<'done' | 'retry'> {
    const { candidate, effort } = route;
    const provider = candidate.provider;
    if (force && this.externalRunning) {
      this.externals[this.activeProvider]?.interrupt();
    }
    let outcome: 'done' | 'retry' = 'done';
    const job = this.externalBusy.then(async () => {
      this.activeProvider = provider;
      this.externalRunning = true;
      this.send({ type: 'running', running: true });
      const session = (this.externals[provider] ??= provider === 'openai' ? new CodexSession(this.tap) : provider === 'antigravity' ? new AntigravitySession(this.tap) : new GeminiSession(this.tap));
      const mode = this.settings.mode ?? (await defaultPermissionMode(this.cwd, accountConfigDir(this.accountId)));
      const result = await session.run({ cwd: this.cwd, model: candidate.model, effort, mode, prompt: text, attachments });
      this.externalRunning = false;
      if (result.ok) {
        if (this.settings.model !== AUTO_MODEL) {
          await enableProvider(provider);
        }
        unblockProvider(provider);
        this.finishTurn(provider);
        this.send({ type: 'running', running: false });
        this.onTurnDone();
      } else if (result.kind === 'interrupted') {
        this.assistantText = '';
        this.send({ type: 'result', costUsd: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, durationMs: 0, isError: true, errorText: 'Gestopt' });
        this.send({ type: 'running', running: false });
      } else {
        if (result.kind === 'auth' || result.kind === 'limit') {
          blockProvider(provider, result.message);
        }
        if (this.settings.model === AUTO_MODEL && !result.output) {
          this.send({ type: 'notice', message: `${PROVIDER_LABELS[provider]} werkt nu niet (${result.message}); een andere provider neemt het over.` });
          outcome = 'retry';
        } else {
          this.assistantText = '';
          this.send({ type: 'error', message: result.message });
          this.send({ type: 'running', running: false });
        }
      }
      if (provider === 'antigravity') {
        refreshAntigravityUsage();
      }
      this.send({ type: 'providers', providers: await providerStatuses(), providerLimits: await providerLimits() });
    });
    this.externalBusy = job.catch(() => undefined);
    await job;
    return outcome;
  }

  private readonly tap: (event: ServerEvent) => void = (event) => {
    if (event.type === 'text_delta') {
      this.assistantText += event.text;
    } else if (event.type === 'init') {
      this.externalSessionId = event.sessionId;
      if (!sessionMetaOf(event.sessionId)?.cwd) {
        void saveSessionMeta(event.sessionId, { cwd: this.cwd });
      }
    }
    this.send(event);
  };

  async setModel(value: string) {
    const provider = providerOf(value);
    if (value === AUTO_MODEL) {
      return;
    }
    if (provider !== 'claude') {
      await enableProvider(provider);
      return;
    }
    await this.claude.setModel(value);
    this.claudeModel = value;
  }

  async setEffort(effort: Effort) {
    if (this.settings.model === AUTO_MODEL || providerOf(this.settings.model ?? '') !== 'claude') {
      return;
    }
    await this.claude.setEffort(effort);
    this.claudeEffort = effort;
  }

  async setMode(mode: Mode) {
    await this.claude.setMode(mode);
  }

  async setAdvisor(advisor: AdvisorModel | null) {
    await this.claude.setAdvisor(advisor);
  }

  async setAutoCompactEnabled(enabled: boolean) {
    await this.claude.setAutoCompactEnabled(enabled);
  }

  async interrupt() {
    if (this.externalRunning) {
      this.externals[this.activeProvider]?.interrupt();
      return;
    }
    await this.claude.interrupt();
  }

  addShellContext(command: string, output: string, exitCode: number) {
    this.shellContext.push(
      `<bash-input>${command}</bash-input>\n<bash-stdout>${output}</bash-stdout>${exitCode ? `\n<bash-exit-code>${exitCode}</bash-exit-code>` : ''}`,
    );
  }

  close() {
    this.claude.close();
    for (const session of Object.values(this.externals)) {
      session?.close();
    }
  }

  // Alleen voor Claude Code zelf (zijn tools, taken, MCP en subagents): doorgegeven aan de Claude-sessie.
  rename(title: string) {
    return this.claude.rename(title);
  }
  stopTask(taskId: string) {
    return this.claude.stopTask(taskId);
  }
  taskOutput(taskId: string) {
    return this.claude.taskOutput(taskId);
  }
  manage() {
    return this.claude.manage();
  }
  toggleMcp(name: string, enabled: boolean) {
    return this.claude.toggleMcp(name, enabled);
  }
  reconnectMcp(name: string) {
    return this.claude.reconnectMcp(name);
  }
  subagentChat(toolUseId: string) {
    return this.claude.subagentChat(toolUseId);
  }
  answerQuestion(id: string, answers: Record<string, string> | null, chat = false) {
    this.claude.answerQuestion(id, answers, chat);
  }
  respond(id: string, decision: Parameters<ClaudeSession['respond']>[1]) {
    this.claude.respond(id, decision);
  }

  peerResult(id: string, ok: boolean, text: string) {
    this.claude.peers.resolve(id, { ok, text });
  }
}
