import { Bot, Check, Copy, Cpu, PanelRightClose, RefreshCw, Square, SquareTerminal, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChatItem, TaskInfo } from '../../../../shared/protocol';
import {
  closeTasksPanel,
  refreshSubagent,
  selectTask,
  send,
  toggleTasksPanel,
  useStore,
} from '../../store';
import { renderItem } from '../ChatView/ChatView';
import Pill, { PillTone } from '../ui/Pill';
import { Chip, Icoonknop, Knop } from '../../vertex';
import styles from './TasksPanel.module.scss';

const KEEP_FINISHED_MS = 12000;

const isRunning = (t: TaskInfo) => t.status === 'running' || t.status === 'pending';

const tone = (t: TaskInfo): PillTone =>
  isRunning(t) ? 'running' : t.status === 'completed' ? 'done' : t.status === 'failed' ? 'error' : 'idle';

const STATUS: Record<string, string> = {
  running: 'bezig',
  pending: 'wacht',
  completed: 'klaar',
  failed: 'fout',
  stopped: 'gestopt',
  killed: 'gestopt',
  paused: 'gepauzeerd',
};

const duration = (ms?: number) => {
  if (!ms) {
    return '';
  }
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`;
};

const iconFor = (kind: TaskInfo['kind']) =>
  kind === 'agent' ? <Bot size={13} /> : kind === 'bash' ? <SquareTerminal size={13} /> : <Wrench size={13} />;

/** Compacte knop in de statusbalk: kost 0px chatruimte en opent/sluit het zijpaneel. */
export const TasksTrigger = () => {
  const tasks = useStore((s) => s.tasks);
  const open = useStore((s) => s.tasksPanelOpen);
  const [now, setNow] = useState(Date.now());
  const running = tasks.filter(isRunning);
  const visible = tasks.filter((t) => isRunning(t) || !t.endedAt || now - t.endedAt < KEEP_FINISHED_MS);
  const finished = visible.length - running.length;

  useEffect(() => {
    if (finished === 0) {
      return undefined;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [finished]);

  if (visible.length === 0 && !open) {
    return null;
  }

  const tooltip = visible
    .map((t) => `${t.subagentType ? `[${t.subagentType}] ` : ''}${t.description || t.id}${isRunning(t) && t.lastTool ? ` → ${t.lastTool}` : ` (${STATUS[t.status] ?? t.status})`}`)
    .join('\n');

  return (
    <button
      type="button"
      className={[styles.trigger, running.length > 0 && styles.triggerActive, open && styles.triggerOpen].filter(Boolean).join(' ')}
      onClick={toggleTasksPanel}
      aria-expanded={open}
      title={`${tooltip}\nKlik om het takenpaneel naast de chat te openen`}
    >
      <span className={running.length > 0 ? styles.dotRunning : styles.dotDone} />
      <span>{running.length > 0 ? `${running.length} ${running.length === 1 ? 'taak' : 'taken'}` : `${visible.length} klaar`}</span>
    </button>
  );
};

/** Glazen zijpaneel naast de chat met volledige live details van subagents en achtergrondprocessen (geen popups). */
export const TasksDrawer = () => {
  const open = useStore((s) => s.tasksPanelOpen);
  const tasks = useStore((s) => s.tasks);
  const selectedId = useStore((s) => s.selectedTaskId);
  const subagentView = useStore((s) => s.subagentView);
  const subagentLive = useStore((s) => s.subagentLive);
  const subActivity = useStore((s) => s.subActivity);
  const taskOutput = useStore((s) => s.taskOutput);
  const chatItems = useStore((s) => s.items);
  const [copied, setCopied] = useState(false);

  const ordered = [...tasks.filter(isRunning), ...tasks.filter((t) => !isRunning(t)).reverse()];

  const selectedTask =
    ordered.find((t) => t.id === selectedId || t.toolUseId === selectedId) ??
    (subagentView ? ordered.find((t) => t.toolUseId === subagentView.toolUseId) : undefined) ??
    ordered[0] ??
    null;

  const activeToolUseId = selectedTask?.toolUseId ?? subagentView?.toolUseId ?? null;
  const isAgent = selectedTask ? selectedTask.kind === 'agent' : Boolean(subagentView);
  const activeRunning = selectedTask
    ? isRunning(selectedTask)
    : Boolean(activeToolUseId && chatItems.some((i) => i.kind === 'tool' && i.id === activeToolUseId && !i.done));

  // Subagent-gesprek of shell-output live ophalen voor de geselecteerde taak.
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    if (isAgent && activeToolUseId) {
      if (!subagentLive[activeToolUseId]) {
        refreshSubagent(activeToolUseId);
      }
      if (!activeRunning || subagentLive[activeToolUseId]) {
        return undefined;
      }
      const timer = setInterval(() => refreshSubagent(activeToolUseId), 2000);
      return () => clearInterval(timer);
    }
    if (selectedTask && selectedTask.hasOutput) {
      send({ type: 'task_output', taskId: selectedTask.id });
      if (!activeRunning) {
        return undefined;
      }
      const timer = setInterval(() => send({ type: 'task_output', taskId: selectedTask.id }), 2000);
      return () => clearInterval(timer);
    }
    return undefined;
  }, [open, isAgent, activeToolUseId, selectedTask?.id, selectedTask?.hasOutput, activeRunning, Boolean(activeToolUseId && subagentLive[activeToolUseId])]);

  if (!open) {
    return null;
  }

  const runningCount = tasks.filter(isRunning).length;

  const agentItems: ChatItem[] | null = activeToolUseId
    ? (subagentLive[activeToolUseId] ?? (subagentView?.toolUseId === activeToolUseId ? subagentView.items : null))
    : null;
  const activity = activeToolUseId ? subActivity[activeToolUseId] : undefined;

  const outputText = selectedTask && taskOutput?.taskId === selectedTask.id ? taskOutput.output : '';

  const fallbackTool = activeToolUseId ? chatItems.find((i) => i.kind === 'tool' && i.id === activeToolUseId) : undefined;
  const fallbackInput = fallbackTool?.kind === 'tool' ? fallbackTool.input : {};
  const title =
    selectedTask?.description ||
    [fallbackInput.subagent_type, fallbackInput.description].filter((v) => typeof v === 'string' && v).join(' · ') ||
    selectedTask?.id ||
    'Subagent';

  const stats = selectedTask
    ? [
        selectedTask.toolUses ? `${selectedTask.toolUses} tools` : '',
        selectedTask.tokens ? `${(selectedTask.tokens / 1000).toFixed(1).replace('.', ',')}k tokens` : '',
        duration(selectedTask.durationMs),
      ].filter(Boolean)
    : [];

  const handleStop = (id: string) => send({ type: 'stop_task', taskId: id });

  const handleRefresh = () => {
    if (isAgent && activeToolUseId) {
      refreshSubagent(activeToolUseId);
    } else if (selectedTask?.hasOutput) {
      send({ type: 'task_output', taskId: selectedTask.id });
    }
  };

  const handleCopyOutput = async () => {
    if (!outputText) {
      return;
    }
    await navigator.clipboard.writeText(outputText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <aside className={styles.drawer} aria-label="Taken en processen">
      <div className={styles.drawerHeader}>
        <Cpu size={15} className={styles.headerIcon} />
        <span className={styles.headerTitle}>Processen & taken</span>
        {runningCount > 0 && <span className={styles.activeCount}>{runningCount} actief</span>}
        <span className={styles.spacer} />
        <Icoonknop maat={32} aria-label="Paneel sluiten" title="Paneel sluiten" onClick={closeTasksPanel}>
          <PanelRightClose size={15} />
        </Icoonknop>
      </div>

      {ordered.length > 0 && (
        <ul className={styles.taskList} role="tablist" aria-label="Actieve en recente taken">
          {ordered.map((task) => {
            const active = selectedTask?.id === task.id;
            const taskRunning = isRunning(task);
            return (
              <li key={task.id}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? `${styles.taskItem} ${styles.taskItemActive}` : styles.taskItem}
                  onClick={() => selectTask(task.id)}
                >
                  <span className={taskRunning ? styles.dotRunning : task.status === 'failed' ? styles.dotError : styles.dotDone} />
                  <span className={styles.taskIcon}>{iconFor(task.kind)}</span>
                  <span className={styles.taskItemBody}>
                    <span className={styles.taskItemTop}>
                      {task.subagentType && <span className={styles.taskType}>{task.subagentType}</span>}
                      <span className={styles.taskItemTitle}>{task.description || task.id}</span>
                    </span>
                    {(task.lastTool || task.summary) && (
                      <span className={styles.taskItemSub}>
                        {taskRunning && task.lastTool ? `→ ${task.lastTool}` : task.summary}
                      </span>
                    )}
                  </span>
                  {duration(task.durationMs) && <span className={styles.taskItemMeta}>{duration(task.durationMs)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selectedTask || subagentView ? (
        <div className={styles.detail}>
          <div className={styles.detailHeader}>
            <div className={styles.detailTop}>
              <div className={styles.detailBadges}>
                {selectedTask?.subagentType && <Chip toon="accent">{selectedTask.subagentType}</Chip>}
                {selectedTask?.kind === 'bash' && <Chip toon="neutraal">Shell</Chip>}
                <Pill tone={selectedTask ? tone(selectedTask) : activeRunning ? 'running' : 'done'}>
                  {selectedTask ? (STATUS[selectedTask.status] ?? selectedTask.status) : activeRunning ? 'bezig' : 'klaar'}
                </Pill>
              </div>
              <div className={styles.detailActions}>
                <Icoonknop maat={32} aria-label="Vernieuwen" title="Vernieuwen" onClick={handleRefresh}>
                  <RefreshCw size={13} />
                </Icoonknop>
                {selectedTask && activeRunning && (
                  <Knop variant="destructief" maat="s" icoon={<Square size={11} />} onClick={() => handleStop(selectedTask.id)}>
                    Stoppen
                  </Knop>
                )}
              </div>
            </div>
            <div className={styles.detailTitle}>{title}</div>
            {(stats.length > 0 || selectedTask?.lastTool || selectedTask?.summary) && (
              <div className={styles.detailMeta}>
                {stats.map((s) => (
                  <span key={s} className={styles.stat}>
                    {s}
                  </span>
                ))}
                {activeRunning && selectedTask?.lastTool && <span className={styles.currentStep}>→ {selectedTask.lastTool}</span>}
                {!activeRunning && selectedTask?.summary && <span className={styles.summaryText}>{selectedTask.summary}</span>}
              </div>
            )}
          </div>

          <div className={styles.detailBody}>
            {isAgent ? (
              <>
                {agentItems === null && !activity?.length && <p className={styles.empty}>Subagent-gegevens laden…</p>}
                {agentItems && agentItems.length === 0 && !activity?.length && (
                  <p className={styles.empty}>De subagent is gestart; stappen en tool-aanroepen verschijnen hier live zodra hij werkt.</p>
                )}
                {agentItems && agentItems.length > 0 && <div className={styles.chat}>{agentItems.map(renderItem)}</div>}
                {(!agentItems || agentItems.length === 0) && activity && activity.length > 0 && (
                  <ol className={styles.activityList}>
                    {activity.map((step) => (
                      <li key={step.id} className={step.kind === 'text' ? styles.activityText : undefined}>
                        {step.label}
                      </li>
                    ))}
                  </ol>
                )}
                {activeRunning && (
                  <div className={styles.liveFooter}>
                    <span className={styles.dotRunning} />
                    <span>{selectedTask?.lastTool ? `Bezig met ${selectedTask.lastTool}…` : 'Subagent is bezig…'}</span>
                  </div>
                )}
              </>
            ) : (
              <div className={styles.outputWrap}>
                <div className={styles.outputBar}>
                  <span>Proces-output</span>
                  {outputText && (
                    <button type="button" className={styles.copyBtn} onClick={handleCopyOutput}>
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? 'Gekopieerd' : 'Kopiëren'}</span>
                    </button>
                  )}
                </div>
                <pre className={styles.output}>{outputText || (activeRunning ? 'Wachten op output…' : '(geen output beschikbaar)')}</pre>
              </div>
            )}
          </div>
        </div>
      ) : (
        <p className={styles.empty}>Geen actieve taken of processen in deze chat.</p>
      )}
    </aside>
  );
};

export default TasksDrawer;
