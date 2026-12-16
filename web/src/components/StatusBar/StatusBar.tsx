import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { AUTO_MODEL, type LimitWindow, type Limits } from '../../../../shared/protocol';
import { openUsage, setAccount, useApp, useStore } from '../../store';
import { TasksTrigger } from '../TasksPanel/TasksPanel';
import Pill from '../ui/Pill';
import Select from '../ui/Select';
import styles from './StatusBar.module.scss';

export const FIVE_HOURS = 5 * 3600;
export const ONE_DAY = 24 * 3600;
export const SEVEN_DAYS = 7 * ONE_DAY;

export type Tone = 'ok' | 'warn' | 'bad' | 'critical';

// Zelfde drempels als ~/.claude/statusline-command.sh.
export const toneForPct = (pct: number): Tone => (pct >= 95 ? 'critical' : pct >= 80 ? 'bad' : pct >= 50 ? 'warn' : 'ok');
export const toneForPace = (used: number, allowed: number): Tone =>
  used >= 95 ? 'critical' : used - allowed > 10 ? 'bad' : used - allowed > 0 ? 'warn' : 'ok';

export const timeLeft = (secs: number) => {
  if (secs <= 0) {
    return '';
  }
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d > 0 ? `${d}d${h}h` : h > 0 ? `${h}h${m}m` : `${m}m`;
};

// Hoeveel procent je op dit moment had mogen verbruiken op basis van verstreken tijd in het venster.
export const allowedPct = (window: LimitWindow, duration: number, now: number): number | null => {
  if (!window.resetsAt || window.resetsAt <= now) {
    return null;
  }
  const elapsed = duration - (window.resetsAt - now);
  return Math.round(Math.min(100, Math.max(0, (elapsed / duration) * 100)));
};

const useNow = () => {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
};

const Value = ({ tone, children }: { tone: Tone; children: string }) => (
  <span className={styles[tone]}>{children}</span>
);

export type UsageWindowItem = { label: string; longLabel: string; duration: number; window: LimitWindow };

export const windowsOf = (limits: Limits): UsageWindowItem[] =>
  [
    { label: '5u', longLabel: '5-uurslimiet', duration: FIVE_HOURS, window: limits.fiveHour },
    { label: '7d', longLabel: 'Weeklimiet', duration: SEVEN_DAYS, window: limits.sevenDay },
    { label: 'dag', longLabel: 'Daglimiet', duration: ONE_DAY, window: limits.day },
  ].filter((w): w is UsageWindowItem => Boolean(w.window));

type ProviderEntry = {
  key: string;
  name: string;
  shortName: string;
  items: UsageWindowItem[];
};

const activeProviderKey = (model: string | null): string => {
  if (!model || model === AUTO_MODEL) {
    return 'claude';
  }
  if (model.startsWith('openai:')) {
    return 'openai';
  }
  if (model.startsWith('gemini:')) {
    return 'gemini';
  }
  if (model.startsWith('antigravity:')) {
    return /claude|gpt|opus|sonnet|haiku/i.test(model) ? 'antigravity:claude' : 'antigravity:gemini';
  }
  return 'claude';
};

const windowSummary = (name: string, item: UsageWindowItem, now: number) => {
  const used = Math.min(100, Math.max(0, item.window.percentage));
  const allowed = allowedPct(item.window, item.duration, now);
  const remaining = item.window.resetsAt > now ? timeLeft(item.window.resetsAt - now) : '';
  return `${name} ${item.label}: ${used}% verbruikt${allowed !== null ? ` (mocht ${allowed}%)` : ''}${remaining ? `, reset over ${remaining}` : ''}`;
};

/** Uitgebreide weergave voor de actieve provider: balkje met doelstreep op het primaire venster + compact secundair venster. */
const PrimaryQuota = ({ entry, now }: { entry: ProviderEntry; now: number }) => {
  const [primary, ...rest] = entry.items;
  const used = Math.min(100, Math.max(0, primary.window.percentage));
  const allowed = allowedPct(primary.window, primary.duration, now);
  const tone = allowed !== null ? toneForPace(used, allowed) : toneForPct(used);
  const remaining = primary.window.resetsAt > now ? timeLeft(primary.window.resetsAt - now) : '';
  const tooltip = entry.items.map((item) => windowSummary(entry.name, item, now)).join('\n');

  return (
    <span className={`${styles.chip} ${styles.chipPrimary}`} title={`${tooltip}\nKlik voor volledig usage-overzicht`}>
      <span className={styles.chipName}>{entry.shortName}</span>
      <span className={styles.meter}>
        <span className={styles.dim}>{primary.label}</span>
        <span className={styles.track}>
          <span className={`${styles.fill} ${styles[`fill_${tone}`]}`} style={{ width: `${used}%` }} />
          {allowed !== null && <span className={styles.target} style={{ left: `${allowed}%` }} />}
        </span>
        <span className={styles.pct}>
          <Value tone={tone}>{`${used}%`}</Value>
          {allowed !== null && <span className={styles.allowed}>{`/${allowed}%`}</span>}
        </span>
        {primary.label === '5u' && remaining && <span className={styles.remaining}>{remaining}</span>}
      </span>
      {rest.map((item) => {
        const wUsed = Math.min(100, Math.max(0, item.window.percentage));
        const wAllowed = allowedPct(item.window, item.duration, now);
        const wTone = wAllowed !== null ? toneForPace(wUsed, wAllowed) : toneForPct(wUsed);
        return (
          <span key={item.label} className={styles.secondary}>
            <span className={styles.dim}>{item.label}</span>
            <span className={styles.pct}>
              <Value tone={wTone}>{`${wUsed}%`}</Value>
              {wAllowed !== null && <span className={styles.allowed}>{`/${wAllowed}%`}</span>}
            </span>
          </span>
        );
      })}
    </span>
  );
};

/** Compacte samenvatting voor de overige providers, zodat de statusbalk overzichtelijk blijft. */
const CompactQuota = ({ entry, now }: { entry: ProviderEntry; now: number }) => {
  const primary = entry.items[0];
  const used = Math.min(100, Math.max(0, primary.window.percentage));
  const allowed = allowedPct(primary.window, primary.duration, now);
  const tone = allowed !== null ? toneForPace(used, allowed) : toneForPct(used);
  const tooltip = entry.items.map((item) => windowSummary(entry.name, item, now)).join('\n');

  return (
    <span className={styles.chip} title={`${tooltip}\nKlik voor volledig usage-overzicht`}>
      <span className={`${styles.statusDot} ${styles[`fill_${tone}`]}`} />
      <span className={styles.chipName}>{entry.shortName}</span>
      <span className={styles.pct}>
        <Value tone={tone}>{`${used}%`}</Value>
        {allowed !== null && <span className={styles.allowed}>{`/${allowed}%`}</span>}
      </span>
    </span>
  );
};

const StatusBar = () => {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => s.running);
  const model = useStore((s) => s.model);
  const selectedModel = useStore((s) => s.selectedModel);
  const models = useStore((s) => s.models);
  const cwd = useStore((s) => s.cwd);
  const limits = useStore((s) => s.limits);
  const context = useStore((s) => s.context);
  const providers = useStore((s) => s.providers);
  const providerLimits = useStore((s) => s.providerLimits);
  const accounts = useApp((s) => s.accounts);
  const accountId = useStore((s) => s.accountId);
  const activeAccount = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const now = useNow();
  const effectiveModel = selectedModel && selectedModel !== AUTO_MODEL ? selectedModel : model;
  const displayModel =
    selectedModel === AUTO_MODEL
      ? 'Auto'
      : selectedModel
        ? (models.find((m) => m.value === selectedModel)?.label ?? selectedModel.replace(/^(openai|gemini|antigravity):/, ''))
        : model;
  const isEnabled = (id: string) => {
    const p = providers.find((x) => x.id === id);
    return Boolean(p?.installed && p?.enabled);
  };

  const entries: ProviderEntry[] = [];
  const claudeItems = windowsOf(limits);
  if (claudeItems.length > 0) {
    entries.push({ key: 'claude', name: 'Claude', shortName: 'Claude', items: claudeItems });
  }
  if (isEnabled('antigravity')) {
    for (const group of providerLimits.antigravityGroups ?? []) {
      const items = windowsOf(group.limits);
      if (items.length > 0) {
        const isGemini = group.family === 'gemini';
        entries.push({
          key: isGemini ? 'antigravity:gemini' : 'antigravity:claude',
          name: isGemini ? 'Antigravity · Gemini' : 'Antigravity · Claude',
          shortName: isGemini ? 'AG·Gemini' : 'AG·Claude',
          items,
        });
      }
    }
  }
  if (isEnabled('openai')) {
    const items = windowsOf(providerLimits.openai ?? {});
    if (items.length > 0) {
      entries.push({ key: 'openai', name: 'Codex', shortName: 'Codex', items });
    }
  }
  if (isEnabled('gemini')) {
    const items = windowsOf(providerLimits.gemini ?? {});
    if (items.length > 0) {
      entries.push({ key: 'gemini', name: 'Gemini CLI', shortName: 'Gemini', items });
    }
  }

  const wantedKey = activeProviderKey(effectiveModel);
  const primary = entries.find((e) => e.key === wantedKey) ?? entries[0] ?? null;
  const others = primary ? entries.filter((e) => e.key !== primary.key) : [];
  const shortPath = cwd ? cwd.split('/').slice(-2).join('/') : '';

  return (
    <footer className={styles.bar}>
      {!connected ? (
        <Pill tone="error">offline</Pill>
      ) : running ? (
        <Pill tone="running">bezig</Pill>
      ) : (
        <Pill tone="idle">klaar</Pill>
      )}
      {accounts.length > 1 && activeAccount && (
        <Select
          kaal
          title={`Claude-account (${activeAccount.configDir})`}
          label={
            <>
              <UserRound size={12} />
              {activeAccount.name}
            </>
          }
          value={activeAccount.id}
          options={accounts.map((a) => ({ value: a.id, label: a.name, hint: a.configDir }))}
          onChange={(value) => setAccount(value)}
        />
      )}
      {displayModel && <span className={styles.model}>{displayModel}</span>}
      {context && (
        <span
          className={styles.segment}
          title={
            context.autoCompactEnabled && context.autoCompactThreshold
              ? `Context: ${context.totalTokens.toLocaleString('nl-NL')} van ${context.autoCompactThreshold.toLocaleString('nl-NL')} tokens (auto-compact; modelvenster ${context.maxTokens.toLocaleString('nl-NL')})`
              : `Context: ${context.totalTokens.toLocaleString('nl-NL')} van ${context.maxTokens.toLocaleString('nl-NL')} tokens`
          }
        >
          <span className={styles.label}>Ctx</span>
          <Value tone={toneForPct(context.percentage)}>{`${context.percentage}%`}</Value>
        </span>
      )}
      <TasksTrigger />
      <button type="button" className={styles.usage} onClick={openUsage} title="Usage-overzicht van alle providers openen">
        {primary ? (
          <span className={styles.quota}>
            <PrimaryQuota entry={primary} now={now} />
            {others.map((entry) => (
              <CompactQuota key={entry.key} entry={entry} now={now} />
            ))}
          </span>
        ) : (
          <span className={styles.dim}>Usage</span>
        )}
      </button>
      <span className={styles.path} title={cwd ?? ''}>
        {shortPath}
      </span>
    </footer>
  );
};

export default StatusBar;
