import {
  query,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type HookCallback,
} from '@anthropic-ai/claude-agent-sdk';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type {
  AdvisorModel,
  Attachment,
  Effort,
  Limits,
  ChatItem,
  ManageInfo,
  Question,
  Mode,
  PermissionDecision,
  ServerEvent,
  Settings,
  TaskInfo,
  Usage,
} from '../shared/protocol.js';
import { AUTO_MODEL } from '../shared/protocol.js';
import { compactBashOutput } from './bashOutput.js';
import { claudeEnv, cliAutoCompactModelSettingsSync, readChromeEnabledSync } from './config.js';
import { PeerTools, PEERS_SERVER } from './peers.js';
import { providerOf } from './providers/catalog.js';
import { assistantBlocks, toolResults, toolSummary } from './mapMessages.js';
import { accountConfigDir, DEFAULT_ACCOUNT_ID, duplicateConnectors, saveContextMax, saveLimits, savedContextMax, savedLimits, savedUi } from './projects.js';

// Laatst bekende abonnementslimieten per account, gedeeld over verbindingen zodat ze direct zichtbaar zijn.
const limitsByAccount = new Map<string, Limits>();
export const getLastLimits = (accountId = DEFAULT_ACCOUNT_ID): Limits => {
  const cached = limitsByAccount.get(accountId);
  if (cached) {
    return cached;
  }
  const saved = savedLimits(accountId);
  limitsByAccount.set(accountId, saved);
  return saved;
};
export const setLastLimits = (limits: Limits, accountId = DEFAULT_ACCOUNT_ID) => {
  const next = { ...getLastLimits(accountId), ...Object.fromEntries(Object.entries(limits).filter(([, v]) => v)) };
  limitsByAccount.set(accountId, next);
  void saveLimits(next, accountId);
};

type RateLimitWindow = { utilization?: number; resetsAt?: number };
const toWindow = (w?: RateLimitWindow) =>
  w?.utilization !== undefined && w.resetsAt ? { percentage: Math.round(w.utilization * 100), resetsAt: w.resetsAt } : undefined;

export const uploadsDir = path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache'), 'claude-ui', 'uploads');

// Bestanden die Claude niet direct kan lezen (xlsx, pdf, zip, …) komen op schijf; Claude krijgt het pad.
export const saveUpload = async (attachment: Attachment) => {
  const dir = path.join(uploadsDir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, path.basename(attachment.name));
  await writeFile(filePath, Buffer.from(attachment.data, attachment.kind === 'text' ? 'utf8' : 'base64'));
  return filePath;
};

type Send = (event: ServerEvent) => void;

const CATEGORY_NAMES: Record<string, string> = {
  system_prompt: 'Systeemprompt',
  system_tools: 'Ingebouwde tools',
  mcp_tools: 'MCP-tools',
  mcp_instructions: 'MCP-instructies',
  custom_agents: 'Subagents',
  memory_files: 'CLAUDE.md en geheugen',
  skills: 'Skills',
};

type PendingPermission = {
  resolve: (result: PermissionResult) => void;
  input: Record<string, unknown>;
  suggestions?: PermissionUpdate[];
};

/** Async-iterable wachtrij: de SDK leest hieruit zolang de sessie open is (streaming input). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiter: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(item: SDKUserMessage) {
    if (this.waiter) {
      this.waiter({ value: item, done: false });
      this.waiter = null;
    } else {
      this.items.push(item);
    }
  }

  close() {
    this.closed = true;
    this.waiter?.({ value: undefined, done: true });
    this.waiter = null;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) {
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => {
          this.waiter = resolve;
        });
      },
    };
  }
}

const buildUserMessage = async (text: string, attachments: Attachment[]): Promise<SDKUserMessage> => ({
  type: 'user',
  parent_tool_use_id: null,
  message: {
    role: 'user',
    content: [
      ...(await Promise.all(
        attachments.map(async (a) =>
          a.kind === 'file'
            ? { type: 'text' as const, text: `<bijlage naam="${a.name}" pad="${await saveUpload(a)}" />` }
            : a.kind === 'image'
          ? {
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: a.mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
                data: a.data,
              },
            }
          : { type: 'text' as const, text: `<bestand naam="${a.name}">\n${a.data}\n</bestand>` },
        ),
      )),
      { type: 'text' as const, text },
    ],
  },
});

export class ClaudeSession {
  sessionId: string | null;
  private readonly queue = new InputQueue();
  private readonly abort = new AbortController();
  private readonly pending = new Map<string, PendingPermission>();
  private readonly streamedMessages = new Set<string>();
  private currentMessageId = '';
  private interrupted = false;
  private readonly pendingQuestions = new Map<string, { resolve: (result: PermissionResult) => void; input: Record<string, unknown> }>();
  /** Uitvoer van `!`-commando's; gaat mee met het volgende bericht, zodat Claude hem ziet (zoals in Claude Code). */
  private shellContext: string[] = [];
  private lastPrompt = '';
  private turnActive = false;
  /** Laatst afgeronde achtergrondtaak: de aanleiding als Claude daarna uit zichzelf verdergaat. */
  private lastFinishedTask: string | null = null;
  /** De lopende beurt wordt afgebroken voor een voorrangsbericht; zijn einde is niet het einde van het werk. */
  private supersededTurns = 0;
  private readonly tasks = new Map<string, TaskInfo>();
  private readonly ignoredTasks = new Set<string>();
  private readonly taskOutputs = new Map<string, string>();
  /** Live gesprek per subagent, op id van de Agent-tool die hem startte. */
  private readonly subagentChats = new Map<string, ChatItem[]>();
  private readonly subagentTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Tokentotalen tot nu toe (modelUsage telt op over de hele sessie); null = onbekend, bij een hervatte sessie. */
  private usageTotals: Usage | null;
  private readonly q: Query;
  readonly peers: PeerTools;

  constructor(
    cwd: string,
    resume: string | null,
    private readonly settings: Settings,
    private readonly send: Send,
    private readonly onTurnDone: () => void,
    private readonly accountId = DEFAULT_ACCOUNT_ID,
  ) {
    this.sessionId = resume;
    this.usageTotals = resume ? null : { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
    const claudeDir = accountConfigDir(accountId);
    const autoCompactModels = cliAutoCompactModelSettingsSync(cwd, claudeDir);
    const chromeEnabled = readChromeEnabledSync(claudeDir);
    this.peers = new PeerTools(send);
    this.q = query({
      prompt: this.queue,
      options: {
        cwd,
        resume: resume ?? undefined,
        model: settings.model && settings.model !== AUTO_MODEL && providerOf(settings.model) === 'claude' ? settings.model : undefined,
        effort: settings.effort ?? undefined,
        extraArgs: chromeEnabled ? { chrome: null } : undefined,
        // CLAUDE_UI: je eigen hooks (bv. meldingen) kunnen hiermee overslaan; de app meldt zelf.
        // CLAUDE_CODE_ARTIFACT: de CLI zet de Artifact-tool in SDK-sessies standaard uit ("sdk_default_off");
        // vóór de spread zodat een eigen CLAUDE_CODE_ARTIFACT=0 (net als in de terminal) hem uit laat.
        env: { CLAUDE_CODE_ARTIFACT: '1', ...claudeEnv(claudeDir), CLAUDE_UI: '1' },
        includePartialMessages: true,
        promptSuggestions: savedUi().promptSuggestions,
        permissionMode: settings.mode ?? undefined,
        // Alleen nodig zodat de gebruiker zelf 'bypassPermissions' kan kiezen; zonder die keuze verandert er niets.
        allowDangerouslySkipPermissions: true,
        settingSources: ['user', 'project', 'local'],
        mcpServers: { [PEERS_SERVER]: this.peers.server() },
        skills: 'all',
        settings: {
          deniedMcpServers: duplicateConnectors(accountId).map((serverName) => ({ serverName })),
          ...(settings.advisor ? { advisorModel: settings.advisor } : {}),
          ...(autoCompactModels ? { modelSettings: autoCompactModels } : {}),
        },
        abortController: this.abort,
        // Het takenpaneel heeft een stopknop per taak; daardoor stopt Esc alleen de beurt en laat het
        // achtergrond-agents en -scripts doorlopen (zonder deze vlag stopt de CLI ze allemaal).
        perTaskStopAffordance: true,
        hooks: {
          PostToolUse: [{ matcher: 'Bash', hooks: [compactBashOutput] }],
          PostModelSwitch: [{ hooks: [this.warnCacheBreak] }],
        },
        canUseTool: (toolName, input, options) =>
          new Promise<PermissionResult>((resolve) => {
            const id = options.toolUseID;
            if (toolName === 'AskUserQuestion') {
              // Claude's vragen met keuzes: de app toont ze als dialoog; het antwoord gaat terug in de tool-invoer.
              this.pendingQuestions.set(id, { resolve, input });
              options.signal.addEventListener('abort', () => {
                if (this.pendingQuestions.delete(id)) {
                  this.send({ type: 'question_cancelled', id });
                  resolve({ behavior: 'deny', message: 'Afgebroken' });
                }
              });
              this.send({ type: 'question', id, questions: (input.questions ?? []) as Question[] });
              return;
            }
            this.pending.set(id, { resolve, input, suggestions: options.suggestions });
            options.signal.addEventListener('abort', () => {
              if (this.pending.delete(id)) {
                this.send({ type: 'permission_cancelled', id });
                resolve({ behavior: 'deny', message: 'Afgebroken' });
              }
            });
            this.send({
              type: 'permission_request',
              id,
              toolName,
              input,
              title: options.title,
              reason: options.decisionReason,
              canAlways: Boolean(options.suggestions?.length),
            });
          }),
      },
    });
    void this.pump();
  }

  /** force: met voorrang ('now'): Claude onderbreekt de lopende beurt en beantwoordt dit bericht meteen. */
  async push(text: string, attachments: Attachment[], force = false) {
    this.send({ type: 'running', running: true });
    this.lastPrompt = text;
    const context = this.shellContext.splice(0).join('\n');
    const message = await buildUserMessage(context ? `${context}\n\n${text}` : text, attachments);
    if (force && this.turnActive) {
      this.supersededTurns += 1;
      message.priority = 'now';
    }
    this.turnActive = true;
    this.queue.push(message);
  }

  /** Een andere model-id kan de prompt-cache van het vorige model niet gebruiken: de volgende beurt schrijft alles opnieuw weg. */
  private readonly warnCacheBreak: HookCallback = async (input) => {
    if (input.hook_event_name === 'PostModelSwitch' && input.source === 'sdk' && input.prompt_cache_warm && input.context_tokens > 0) {
      this.send({
        type: 'notice',
        message: `Model gewisseld midden in het gesprek: de prompt-cache (${Math.round(input.context_tokens / 1000)}k tokens) gaat verloren en wordt bij de volgende beurt opnieuw opgebouwd.`,
      });
    }
    return {};
  };

  /** Het lopende Claude Code-proces schrijft zijn eigen titel steeds opnieuw in het transcript; zonder dit zet het de oude naam terug. */
  async rename(title: string) {
    await (this.q as Query & { renameSession(title: string, sessionId?: string): Promise<void> }).renameSession(title, this.sessionId ?? undefined);
  }

  async setModel(model: string) {
    await this.q.setModel(model);
  }

  async stopTask(taskId: string) {
    try {
      await this.q.stopTask(taskId);
    } catch {
      const task = this.tasks.get(taskId);
      if (task && ['running', 'pending'].includes(task.status)) {
        this.updateTask(taskId, { status: 'stopped' });
      }
    }
  }

  /** Laatste deel van de output van een achtergrondtaak (alleen bestanden die de SDK zelf meldde). */
  async taskOutput(taskId: string) {
    const file = this.taskOutputs.get(taskId);
    if (!file) {
      return '(geen output beschikbaar)';
    }
    const text = await readFile(file, 'utf8').catch(() => '(output niet leesbaar)');
    return text.length > 64000 ? `…\n${text.slice(-64000)}` : text;
  }

  async manage(): Promise<ManageInfo> {
    const [mcp, commands, agents] = await Promise.all([
      this.q.mcpServerStatus(),
      this.q.supportedCommands(),
      this.q.supportedAgents(),
    ]);
    return {
      mcp: mcp.map((m) => ({ name: m.name, status: m.status, scope: m.scope, error: m.error, tools: m.tools?.length ?? 0 })),
      commands: commands.map((c) => ({ name: c.name, description: c.description })),
      agents: agents.map((a) => ({ name: a.name, description: a.description })),
    };
  }

  async toggleMcp(name: string, enabled: boolean) {
    await this.q.toggleMcpServer(name, enabled);
  }

  async reconnectMcp(name: string) {
    await this.q.reconnectMcpServer(name);
  }

  private recordSubagent(parentId: string, message: SDKMessage) {
    const chat = this.subagentChats.get(parentId) ?? [];
    if (message.type === 'assistant') {
      for (const block of assistantBlocks(message.message)) {
        if (chat.some((i) => i.id === block.id)) {
          continue;
        }
        chat.push(
          block.kind === 'tool'
            ? { kind: 'tool', id: block.id, name: block.name, input: block.input, done: false }
            : { kind: 'assistant', id: block.id, text: block.text, streaming: false },
        );
      }
    } else if (message.type === 'user') {
      for (const result of toolResults(message.message)) {
        const tool = chat.find((i) => i.id === result.id);
        if (tool?.kind === 'tool') {
          Object.assign(tool, { output: result.output, isError: result.isError, done: true });
        }
      }
      const content = (message.message as { content?: unknown }).content;
      const text = typeof content === 'string' ? content : '';
      if (text && !chat.some((i) => i.kind === 'user')) {
        chat.push({ kind: 'user', id: `${parentId}:prompt`, text, attachments: [] });
      }
    } else {
      return;
    }
    this.subagentChats.set(parentId, chat);
    // Hooguit een paar keer per seconde versturen, ook bij veel kleine berichten.
    if (!this.subagentTimers.has(parentId)) {
      this.subagentTimers.set(
        parentId,
        setTimeout(() => {
          this.subagentTimers.delete(parentId);
          this.send({ type: 'subagent', toolUseId: parentId, items: this.subagentChats.get(parentId) ?? [], live: true });
        }, 300),
      );
    }
  }

  /** Live gesprek van een subagent, als die in deze sessie draaide. */
  subagentChat(toolUseId: string) {
    return this.subagentChats.get(toolUseId);
  }

  private updateTask(id: string, patch: Partial<TaskInfo>) {
    const current = this.tasks.get(id) ?? {
      id,
      kind: 'other' as const,
      description: '',
      status: 'running',
      background: false,
      hasOutput: false,
    };
    const next = { ...current, ...patch };
    if (['running', 'pending'].includes(next.status)) {
      next.endedAt = undefined;
    } else if (!next.endedAt) {
      next.endedAt = Date.now();
    }
    this.tasks.set(id, next);
    this.send({ type: 'tasks', tasks: [...this.tasks.values()] });
  }

  private taskKind(taskType: string, subagentType?: unknown): TaskInfo['kind'] {
    return subagentType || taskType.includes('agent') ? 'agent' : taskType.includes('bash') ? 'bash' : 'other';
  }

  private sendTasks() {
    this.send({ type: 'tasks', tasks: [...this.tasks.values()] });
  }

  /**
   * Synchroniseert de live achtergrondtaken uit `background_tasks_changed` (bron van waarheid van de SDK),
   * zodat een gemiste `task_notification` een taak nooit eeuwig op "bezig" laat staan.
   */
  private syncBackgroundTasks(
    live: Array<{ task_id: string; task_type: string; subagent_type?: string; description: string; ambient?: boolean }>,
  ) {
    const liveIds = new Set<string>();
    let changed = false;
    for (const item of live) {
      if (item.ambient) {
        this.ignoredTasks.add(item.task_id);
        continue;
      }
      liveIds.add(item.task_id);
      const existing = this.tasks.get(item.task_id);
      if (!existing || !existing.background || !['running', 'pending'].includes(existing.status)) {
        this.tasks.set(item.task_id, {
          id: item.task_id,
          kind: existing?.kind ?? this.taskKind(item.task_type, item.subagent_type),
          description: item.description || existing?.description || '',
          subagentType: item.subagent_type ?? existing?.subagentType,
          background: true,
          toolUseId: existing?.toolUseId,
          status: 'running',
          hasOutput: existing?.hasOutput ?? false,
          tokens: existing?.tokens,
          toolUses: existing?.toolUses,
          durationMs: existing?.durationMs,
          lastTool: existing?.lastTool,
          summary: existing?.summary,
        });
        changed = true;
      }
    }
    const now = Date.now();
    for (const [id, task] of this.tasks) {
      if (task.background && ['running', 'pending'].includes(task.status) && !liveIds.has(id)) {
        this.tasks.set(id, { ...task, status: 'completed', endedAt: task.endedAt ?? now });
        changed = true;
      }
    }
    if (changed) {
      this.sendTasks();
    }
  }

  private settleTasks(predicate: (task: TaskInfo) => boolean, status: string) {
    const now = Date.now();
    let changed = false;
    for (const [id, task] of this.tasks) {
      if (['running', 'pending'].includes(task.status) && predicate(task)) {
        this.tasks.set(id, { ...task, status, endedAt: task.endedAt ?? now });
        changed = true;
      }
    }
    if (changed) {
      this.sendTasks();
    }
  }

  private handleTaskMessage(message: SDKMessage & { type: 'system' }) {
    const m = message as Record<string, unknown> & { subtype: string; task_id?: string };
    if (!m.task_id) {
      return;
    }
    if (m.subtype === 'task_started' && (m.ambient || m.skip_transcript)) {
      this.ignoredTasks.add(m.task_id);
      return;
    }
    if (this.ignoredTasks.has(m.task_id)) {
      if (m.subtype === 'task_notification') {
        this.ignoredTasks.delete(m.task_id);
      }
      return;
    }
    const usage = m.usage as { total_tokens: number; tool_uses: number; duration_ms: number } | undefined;
    const usagePatch = usage ? { tokens: usage.total_tokens, toolUses: usage.tool_uses, durationMs: usage.duration_ms } : {};
    switch (m.subtype) {
      case 'task_started': {
        const taskType = String(m.task_type ?? '');
        this.updateTask(m.task_id, {
          kind: this.taskKind(taskType, m.subagent_type),
          description: String(m.description ?? ''),
          subagentType: m.subagent_type as string | undefined,
          background: Boolean(m.is_backgrounded),
          toolUseId: m.tool_use_id as string | undefined,
          status: 'running',
        });
        return;
      }
      case 'task_progress':
        this.updateTask(m.task_id, {
          ...usagePatch,
          lastTool: m.last_tool_name as string | undefined,
          summary: (m.summary as string | undefined) ?? this.tasks.get(m.task_id)?.summary,
        });
        return;
      case 'task_updated': {
        const patch = (m.patch ?? {}) as { status?: string; description?: string; is_backgrounded?: boolean; error?: string };
        this.updateTask(m.task_id, {
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.description ? { description: patch.description } : {}),
          ...(patch.is_backgrounded !== undefined ? { background: patch.is_backgrounded } : {}),
          ...(patch.error ? { summary: patch.error } : {}),
        });
        return;
      }
      case 'task_notification':
        if (m.output_file) {
          this.taskOutputs.set(m.task_id, String(m.output_file));
        }
        this.updateTask(m.task_id, {
          ...usagePatch,
          status: String(m.status),
          summary: String(m.summary ?? ''),
          hasOutput: Boolean(m.output_file),
        });
        {
          const task = this.tasks.get(m.task_id);
          const what = task?.kind === 'agent' ? 'Subagent' : task?.kind === 'bash' ? 'Achtergrondcommando' : 'Taak';
          const status = m.status === 'completed' ? 'klaar' : m.status === 'failed' ? 'mislukt' : 'gestopt';
          this.lastFinishedTask = `${what} ${status}${task?.description ? `: ${task.description}` : ''}`;
        }
        return;
    }
  }

  /**
   * Claude begint een beurt zonder bericht van de gebruiker (bv. omdat een subagent of achtergrondtaak klaar is):
   * meld dat apart, zodat de app het niet aan het vorige antwoord vastplakt.
   */
  private startOwnTurn() {
    if (this.turnActive) {
      return;
    }
    this.turnActive = true;
    this.send({ type: 'running', running: true });
    this.send({ type: 'turn_started', reason: this.lastFinishedTask ?? 'Claude gaat uit zichzelf verder' });
    this.lastFinishedTask = null;
  }

  async setMode(mode: Mode) {
    await this.q.setPermissionMode(mode);
  }

  get isBusy() {
    return this.turnActive;
  }

  async setEffort(effort: Effort) {
    await this.q.applyFlagSettings({ effortLevel: effort });
  }

  async setAdvisor(advisor: AdvisorModel | null) {
    await this.q.applyFlagSettings({ advisorModel: advisor });
  }

  async setAutoCompactEnabled(enabled: boolean) {
    await this.q.applyFlagSettings({ autoCompactEnabled: enabled });
    void this.sendContext();
  }

  async interrupt() {
    this.interrupted = true;
    this.cancelPending('Gestopt door de gebruiker.');
    await this.q.interrupt();
  }

  private cancelPending(reason: string) {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      this.send({ type: 'permission_cancelled', id });
      pending.resolve({ behavior: 'deny', message: reason });
    }
    for (const [id, pending] of this.pendingQuestions) {
      this.pendingQuestions.delete(id);
      this.send({ type: 'question_cancelled', id });
      pending.resolve({ behavior: 'deny', message: reason });
    }
  }

  addShellContext(command: string, output: string, exitCode: number) {
    this.shellContext.push(
      `<bash-input>${command}</bash-input>\n<bash-stdout>${output}</bash-stdout>${exitCode ? `\n<bash-exit-code>${exitCode}</bash-exit-code>` : ''}`,
    );
  }

  /** `chat`: de gebruiker wil eerst over de vragen praten ("Chat about this" in Claude Code) in plaats van ze te beantwoorden. */
  answerQuestion(id: string, answers: Record<string, string> | null, chat = false) {
    const pending = this.pendingQuestions.get(id);
    if (!pending) {
      return;
    }
    this.pendingQuestions.delete(id);
    if (chat) {
      pending.resolve({ behavior: 'deny', message: 'De gebruiker wil eerst met je over deze vragen praten en beantwoordt ze nu niet. Stel ze niet opnieuw; stop en wacht op zijn volgende bericht.' });
      return;
    }
    if (!answers) {
      pending.resolve({ behavior: 'deny', message: 'De gebruiker heeft de vraag overgeslagen; ga verder op basis van je eigen inschatting of vraag het in tekst.' });
      return;
    }
    pending.resolve({ behavior: 'allow', updatedInput: { ...pending.input, answers } });
  }

  respond(id: string, decision: PermissionDecision) {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.pending.delete(id);
    if (decision === 'deny') {
      pending.resolve({ behavior: 'deny', message: 'De gebruiker heeft deze actie geweigerd.' });
      return;
    }
    pending.resolve({
      behavior: 'allow',
      updatedInput: pending.input,
      updatedPermissions:
        // Net als "don't ask again" in Claude Code: opslaan in .claude/settings.local.json van het project.
        decision === 'always'
          ? pending.suggestions?.map((s) =>
              // Een moduswissel (bv. naar acceptEdits) geldt alleen voor deze sessie, zoals in Claude Code.
              s.type === 'setMode'
                ? { ...s, destination: 'session' as const }
                : { ...s, destination: s.destination === 'session' ? ('localSettings' as const) : s.destination },
            )
          : undefined,
    });
  }

  close() {
    for (const timer of this.subagentTimers.values()) {
      clearTimeout(timer);
    }
    this.subagentTimers.clear();
    this.peers.close();
    this.cancelPending('Sessie gesloten.');
    this.queue.close();
    this.abort.abort();
    this.q.close();
  }

  private async sendContext() {
    const usage = await this.q.getContextUsage().catch(() => null);
    if (usage) {
      // Gebruik de auto-compact-drempel wanneer auto-compact aan staat, zodat de balk het moment van compacten toont.
      const effectiveMax = usage.isAutoCompactEnabled && usage.autoCompactThreshold ? usage.autoCompactThreshold : usage.maxTokens;
      if (effectiveMax && effectiveMax !== savedContextMax(this.accountId)) {
        void saveContextMax(effectiveMax, this.accountId);
      }
      const percentage = effectiveMax ? Math.min(100, Math.round((usage.totalTokens / effectiveMax) * 100)) : Math.min(100, Math.round(usage.percentage));
      const servers = new Map<string, number>();
      for (const tool of usage.mcpTools.filter((t) => t.isLoaded !== false)) {
        servers.set(tool.serverName, (servers.get(tool.serverName) ?? 0) + tool.tokens);
      }
      this.send({
        type: 'context',
        percentage,
        totalTokens: usage.totalTokens,
        maxTokens: usage.maxTokens,
        autoCompactThreshold: usage.autoCompactThreshold,
        autoCompactEnabled: usage.isAutoCompactEnabled,
        breakdown: {
          categories: usage.categories
            .filter((c) => c.kind === 'used' && c.id !== 'messages' && c.tokens > 0)
            .map((c) => ({ name: (c.id && CATEGORY_NAMES[c.id]) || c.name, tokens: c.tokens })),
          memoryFiles: usage.memoryFiles.map((f) => ({ name: f.path, tokens: f.tokens })),
          mcpServers: [...servers].map(([name, tokens]) => ({ name, tokens })),
        },
      });
    }
  }

  private async pump() {
    try {
      for await (const message of this.q) {
        this.handle(message);
      }
    } catch (error) {
      if (!this.abort.signal.aborted) {
        this.send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      this.settleTasks(() => true, 'stopped');
      this.cancelPending('Sessie gestopt.');
      this.send({ type: 'running', running: false });
    }
  }

  private handle(message: SDKMessage) {
    if (message.type !== 'system' && 'parent_tool_use_id' in message && message.parent_tool_use_id) {
      // Activiteit van een subagent: tonen in de kaart van de Agent-tool die hem startte.
      this.recordSubagent(message.parent_tool_use_id, message);
      if (message.type === 'assistant') {
        for (const block of assistantBlocks(message.message)) {
          this.send({
            type: 'sub_activity',
            parentId: message.parent_tool_use_id,
            id: block.id,
            kind: block.kind,
            label: block.kind === 'tool' ? `${block.name} ${toolSummary(block.input)}`.trim() : block.text.slice(0, 300),
          });
        }
      }
      return;
    }
    switch (message.type) {
      case 'system':
        if (message.subtype.startsWith('task_')) {
          this.handleTaskMessage(message);
        } else if (message.subtype === 'background_tasks_changed') {
          this.syncBackgroundTasks(
            (message as unknown as { tasks?: Array<{ task_id: string; task_type: string; subagent_type?: string; description: string; ambient?: boolean }> }).tasks ?? [],
          );
        } else if (message.subtype === 'init') {
          this.sessionId = message.session_id;
          this.send({
            type: 'init',
            sessionId: message.session_id,
            model: message.model,
            cwd: message.cwd,
            permissionMode: message.permissionMode,
            apiKeySource: message.apiKeySource,
          });
        } else if (message.subtype === 'compact_boundary') {
          const { trigger, pre_tokens, post_tokens } = message.compact_metadata;
          const tokens = (n: number) => `${Math.round(n / 1000)}k`;
          this.send({
            type: 'marker',
            text: `${trigger === 'auto' ? 'Automatisch samengevat' : 'Gesprek samengevat'} (${tokens(pre_tokens)}${post_tokens ? ` → ${tokens(post_tokens)}` : ''} tokens)`,
          });
        } else if (message.subtype === 'status' && message.permissionMode && message.permissionMode !== this.settings.mode) {
          // Claude Code wisselt zelf van modus, bv. na het goedkeuren van een plan (ExitPlanMode).
          this.settings.mode = message.permissionMode;
          this.send({ type: 'settings', ...this.settings });
        }
        return;
      case 'stream_event': {
        const event = message.event;
        if (event.type === 'message_start') {
          this.startOwnTurn();
          this.currentMessageId = event.message.id;
        } else if (event.type === 'content_block_start' && event.content_block.type === 'text') {
          this.streamedMessages.add(this.currentMessageId);
          this.send({ type: 'text_start', id: `${this.currentMessageId}:${event.index}` });
        } else if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
          this.send({ type: 'tool_preparing', name: event.content_block.name });
        } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          this.send({ type: 'text_delta', id: `${this.currentMessageId}:${event.index}`, text: event.delta.text });
        } else if (event.type === 'content_block_stop') {
          this.send({ type: 'text_end', id: `${this.currentMessageId}:${event.index}` });
        }
        return;
      }
      case 'assistant':
        this.startOwnTurn();
        for (const block of assistantBlocks(message.message)) {
          if (block.kind === 'tool') {
            this.send({ type: 'tool_start', id: block.id, name: block.name, input: block.input });
          } else if (!this.streamedMessages.has(message.message.id)) {
            this.send({ type: 'text_start', id: block.id });
            this.send({ type: 'text_delta', id: block.id, text: block.text });
            this.send({ type: 'text_end', id: block.id });
          }
        }
        return;
      case 'user':
        for (const result of toolResults(message.message)) {
          this.send({ type: 'tool_end', ...result });
          this.settleTasks((t) => !t.background && t.toolUseId === result.id, result.isError ? 'failed' : 'completed');
        }
        return;
      case 'result': {
        // Een /-command dat de SDK niet kan uitvoeren: de app opent het in de ingebouwde terminal.
        const resultText = message.subtype === 'success' ? String(message.result ?? '') : '';
        const slash = this.lastPrompt.trim().match(/^\/[\w:-]+/)?.[0];
        if (slash && /isn't available in this environment|in the terminal for details/i.test(resultText)) {
          this.send({ type: 'needs_terminal', command: this.lastPrompt.trim() });
        } else if (/please run \/login|not logged in|invalid api key/i.test(`${resultText} ${JSON.stringify((message as { errors?: unknown }).errors ?? '')}`)) {
          // Niet (meer) ingelogd: meteen het inlogscherm openen in plaats van alleen een foutmelding.
          this.send({ type: 'needs_login' });
        }
        const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
        for (const model of Object.values(message.modelUsage ?? {})) {
          if (model.contextWindow && !savedContextMax(this.accountId)) {
            void saveContextMax(model.contextWindow, this.accountId);
          }
          totals.input += model.inputTokens;
          totals.output += model.outputTokens;
          totals.cacheRead += model.cacheReadInputTokens;
          totals.cacheCreation += model.cacheCreationInputTokens;
        }
        const previous = this.usageTotals;
        const keys = Object.keys(totals) as (keyof Usage)[];
        // Eerste beurt van een hervatte sessie: de totalen bevatten de eerdere beurten al, dus alleen de hoofdloop van deze beurt.
        const usage: Usage = !previous
          ? {
              input: message.usage.input_tokens,
              output: message.usage.output_tokens,
              cacheRead: message.usage.cache_read_input_tokens,
              cacheCreation: message.usage.cache_creation_input_tokens,
            }
          : keys.some((k) => totals[k] < previous[k])
            ? totals
            : (Object.fromEntries(keys.map((k) => [k, totals[k] - previous[k]])) as Usage);
        // Een resultaat na een crash kan nullen bevatten; dan blijft het vorige totaal de basis.
        if (keys.some((k) => totals[k] > 0)) {
          this.usageTotals = totals;
        }
        this.send({
          type: 'result',
          costUsd: message.total_cost_usd,
          usage,
          durationMs: message.duration_ms,
          isError: message.subtype !== 'success' || message.is_error,
          errorText: this.supersededTurns > 0
            ? 'Onderbroken voor je nieuwe bericht'
            : this.interrupted
            ? 'Gestopt'
            : message.subtype !== 'success'
              ? message.errors?.join('\n')
              : undefined,
        });
        const wasInterrupted = this.interrupted;
        this.interrupted = false;
        if (this.supersededTurns > 0) {
          // Afgebroken voor een voorrangsbericht: dat bericht loopt nu, dus nog niet "klaar" melden.
          this.supersededTurns -= 1;
          return;
        }
        this.settleTasks((t) => !t.background, wasInterrupted ? 'stopped' : 'completed');
        this.turnActive = false;
        this.send({ type: 'running', running: false });
        this.onTurnDone();
        void this.sendContext();
        return;
      }
      case 'rate_limit_event': {
        const info = message.rate_limit_info as { unifiedWindows?: Record<string, RateLimitWindow> };
        const windows = info.unifiedWindows ?? {};
        const prev = getLastLimits(this.accountId);
        const next: Limits = {
          fiveHour: toWindow(windows.five_hour) ?? prev.fiveHour,
          sevenDay: toWindow(windows.seven_day) ?? prev.sevenDay,
        };
        setLastLimits(next, this.accountId);
        this.send({ type: 'limits', limits: next });
        return;
      }
      case 'prompt_suggestion':
        this.send({ type: 'prompt_suggestion', suggestion: message.suggestion });
        return;
      default:
        return;
    }
  }
}
