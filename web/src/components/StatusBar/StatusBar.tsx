import { useEffect, useState } from 'react';
import type { LimitWindow, Limits } from '../../../../shared/protocol';
import { openUsage, useStore } from '../../store';
import Pill from '../ui/Pill';
import styles from './StatusBar.module.scss';

const FIVE_HOURS = 5 * 3600;

type Tone = 'ok' | 'warn' | 'bad' | 'critical';

// Zelfde drempels als ~/.claude/statusline-command.sh.
const toneForPct = (pct: number): Tone => (pct >= 95 ? 'critical' : pct >= 80 ? 'bad' : pct >= 50 ? 'warn' : 'ok');
const toneForPace = (used: number, elapsed: number): Tone =>
  used >= 95 ? 'critical' : used - elapsed > 10 ? 'bad' : used - elapsed > 0 ? 'warn' : 'ok';

const timeLeft = (secs: number) => {
  if (secs <= 0) {
    return '';
  }
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d > 0 ? `${d}d${h}h` : h > 0 ? `${h}h${m}m` : `${m}m`;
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

type Window = { label: string; window: LimitWindow; extra?: string };

const windowsOf = (limits: Limits): Window[] =>
  [
    { label: '5u', window: limits.fiveHour },
    { label: '7d', window: limits.sevenDay },
    { label: 'dag', window: limits.day },
  ].filter((w): w is Window => Boolean(w.window));

// Tempo in het 5-uursvenster: gebruik tegenover hoeveel van het venster al voorbij is (zoals de Claude Code-statusline).
const pace = (window: LimitWindow, now: number) => {
  const elapsed = Math.min(100, Math.max(0, ((FIVE_HOURS - (window.resetsAt - now)) / FIVE_HOURS) * 100));
  return { tone: toneForPace(window.percentage, elapsed), text: `tempo: ${window.percentage}% gebruikt bij ${Math.round(elapsed)}% van het venster (x1.25: ${Math.round(window.percentage * 5)}%)` };
};

/** Eén venster als accubalkje: hoe voller, hoe meer er nog over is. Details in de tooltip. */
const Meter = ({ name, item, now, tone }: { name: string; item: Window; now: number; tone: Tone }) => {
  const left = Math.max(0, 100 - item.window.percentage);
  const reset = item.window.resetsAt > now ? `, weer vol over ${timeLeft(item.window.resetsAt - now)}` : '';
  return (
    <span className={styles.meter} title={`${name} ${item.label}: nog ${left}% over (${item.window.percentage}% gebruikt)${reset}${item.extra ? `\n${item.extra}` : ''}`}>
      <span className={styles.dim}>{item.label}</span>
      <span className={styles.track}>
        <span className={`${styles.fill} ${styles[`fill_${tone}`]}`} style={{ width: `${left}%` }} />
      </span>
      <Value tone={tone}>{`${item.window.percentage}% gebruikt`}</Value>
      <span className={styles.dim}>· nog {left}%</span>
      {item.window.resetsAt > now && <span className={styles.dim}>· {timeLeft(item.window.resetsAt - now)}</span>}
    </span>
  );
};

const Quota = ({ name, limits, now, claude }: { name: string; limits: Limits; now: number; claude?: boolean }) => {
  const items = windowsOf(limits);
  if (items.length === 0) {
    return null;
  }
  return (
    <span className={styles.chip}>
      <span className={styles.chipName}>{name}</span>
      {items.map((item) => {
        const paced = claude && item.label === '5u' ? pace(item.window, now) : null;
        return <Meter key={item.label} name={name} item={{ ...item, extra: paced?.text }} now={now} tone={paced?.tone ?? toneForPct(item.window.percentage)} />;
      })}
    </span>
  );
};

const StatusBar = () => {
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => s.running);
  const model = useStore((s) => s.model);
  const cwd = useStore((s) => s.cwd);
  const limits = useStore((s) => s.limits);
  const context = useStore((s) => s.context);
  const providers = useStore((s) => s.providers);
  const providerLimits = useStore((s) => s.providerLimits);
  const now = useNow();
  const on = (id: string) => providers.find((p) => p.id === id)?.available;

  return (
    <footer className={styles.bar}>
      {!connected ? (
        <Pill tone="error">offline</Pill>
      ) : running ? (
        <Pill tone="running">bezig</Pill>
      ) : (
        <Pill tone="idle">klaar</Pill>
      )}
      {model && <span className={styles.model}>{model}</span>}
      {context && (
        <span className={styles.segment} title={`Context: ${context.totalTokens.toLocaleString('nl-NL')} van ${context.maxTokens.toLocaleString('nl-NL')} tokens`}>
          <span className={styles.label}>Ctx</span>
          <Value tone={toneForPct(context.percentage)}>{`${context.percentage}%`}</Value>
        </span>
      )}
      <span className={styles.quota}>
        <span className={styles.dim}>Over:</span>
        <button type="button" className={styles.usage} onClick={openUsage} title="Usage-overzicht van Claude openen">
          {limits.fiveHour || limits.sevenDay ? <Quota name="Claude" limits={limits} now={now} claude /> : <span className={styles.dim}>Claude usage</span>}
        </button>
        {on('antigravity') &&
          (providerLimits.antigravityGroups ?? []).map((group) => (
            <Quota key={group.name} name={group.family === 'gemini' ? 'Antigravity · Gemini' : 'Antigravity · Claude'} limits={group.limits} now={now} />
          ))}
        {on('openai') && <Quota name="Codex" limits={providerLimits.openai ?? {}} now={now} />}
        {on('gemini') && <Quota name="Gemini CLI" limits={providerLimits.gemini ?? {}} now={now} />}
      </span>
      <span className={styles.path} title={cwd ?? ''}>
        {cwd ?? ''}
      </span>
    </footer>
  );
};

export default StatusBar;
