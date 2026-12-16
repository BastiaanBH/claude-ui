import { Gauge, RefreshCw } from 'lucide-react';
import type { LimitWindow, TokenCount } from '../../../../shared/protocol';
import { closeUsage, formatTokens, send, useApp, useStore } from '../../store';
import { allowedPct, FIVE_HOURS, ONE_DAY, SEVEN_DAYS, timeLeft as formatTimeLeft, toneForPace, toneForPct, windowsOf } from '../StatusBar/StatusBar';
import Dialog from '../ui/Dialog';
import { Chip, Icoonknop } from '../../vertex';
import styles from './UsagePanel.module.scss';

const toneClass = (tone: ReturnType<typeof toneForPct>) => (tone === 'ok' ? styles.ok : tone === 'warn' ? styles.warn : styles.bad);

const durationForClaudeLabel = (label: string): number | null => {
  const lower = label.toLowerCase();
  if (lower.includes('session') || lower.includes('5')) {
    return FIVE_HOURS;
  }
  if (lower.includes('week') || lower.includes('7')) {
    return SEVEN_DAYS;
  }
  if (lower.includes('day') || lower.includes('dag')) {
    return ONE_DAY;
  }
  return null;
};

const WindowCard = ({
  label,
  percentage,
  resetsAt,
  resetsText,
  duration,
  now,
}: {
  label: string;
  percentage: number;
  resetsAt?: number;
  resetsText?: string;
  duration: number | null;
  now: number;
}) => {
  const used = Math.min(100, Math.max(0, percentage));
  const allowed = duration && resetsAt ? allowedPct({ percentage: used, resetsAt } as LimitWindow, duration, now) : null;
  const tone = allowed !== null ? toneForPace(used, allowed) : toneForPct(used);
  const cls = toneClass(tone);
  const left = resetsAt && resetsAt > now ? formatTimeLeft(resetsAt - now) : '';

  return (
    <li>
      <div className={styles.row}>
        <span className={styles.label}>{label}</span>
        <span className={styles.pctWrap}>
          <span className={`${styles.pct} ${cls}`}>{used}%</span>
          {allowed !== null && <span className={styles.allowed}>mocht {allowed}%</span>}
        </span>
      </div>
      <div className={styles.bar}>
        <span className={`${styles.barFill} ${cls}`} style={{ width: `${used}%` }} />
        {allowed !== null && <span className={styles.barTarget} style={{ left: `${allowed}%` }} title={`Mocht ${allowed}% verbruikt hebben`} />}
      </div>
      {(resetsText || left) && (
        <div className={styles.reset}>
          {resetsText ? `reset ${resetsText}` : 'reset'}
          {left && ` · nog ${left}`}
        </div>
      )}
    </li>
  );
};

const TokenList = ({ title, items, max }: { title: string; items: TokenCount[]; max: number }) =>
  items.length === 0 ? null : (
    <section className={styles.section}>
      <h4 className={styles.sectionTitle}>{title}</h4>
      <ul className={styles.contributors}>
        {[...items]
          .sort((a, b) => b.tokens - a.tokens)
          .map((item) => (
            <li key={item.name}>
              <span className={styles.contribPct}>{formatTokens(item.tokens)}</span>
              <span className={styles.contribBar}>
                <span style={{ width: `${Math.min(100, (item.tokens / max) * 100)}%` }} />
              </span>
              <span className={styles.contribText}>{item.name}</span>
            </li>
          ))}
      </ul>
    </section>
  );

/** Wat skills, MCP-servers, CLAUDE.md en dergelijke in deze chat standaard in de context zetten, los van het gesprek. */
const ContextCosts = () => {
  const context = useStore((s) => s.context);
  const breakdown = context?.breakdown;
  const effectiveMax = context?.autoCompactEnabled && context.autoCompactThreshold ? context.autoCompactThreshold : (context?.maxTokens ?? 0);
  return (
    <>
      <h3 className={`${styles.heading} ${styles.contextHeading}`}>Vaste contextkosten van deze chat</h3>
      {!context || !breakdown ? (
        <p className={styles.empty}>Zichtbaar na de eerste beurt in deze chat.</p>
      ) : (
        <>
          <TokenList title="Per onderdeel" items={breakdown.categories} max={effectiveMax} />
          <TokenList title="MCP-servers (geladen tools)" items={breakdown.mcpServers} max={effectiveMax} />
          <TokenList title="CLAUDE.md en geheugen" items={breakdown.memoryFiles} max={effectiveMax} />
        </>
      )}
    </>
  );
};

const UsagePanel = () => {
  const report = useApp((s) => s.usageReport);
  const limits = useStore((s) => s.limits);
  const providers = useStore((s) => s.providers);
  const providerLimits = useStore((s) => s.providerLimits);
  const now = Date.now() / 1000;

  const isEnabled = (id: string) => {
    const p = providers.find((x) => x.id === id);
    return Boolean(p?.installed && p?.enabled);
  };

  const otherProviders: Array<{ name: string; windows: ReturnType<typeof windowsOf> }> = [];
  if (isEnabled('antigravity')) {
    for (const group of providerLimits.antigravityGroups ?? []) {
      const w = windowsOf(group.limits);
      if (w.length > 0) {
        otherProviders.push({
          name: group.family === 'gemini' ? 'Antigravity · Gemini' : 'Antigravity · Claude',
          windows: w,
        });
      }
    }
  }
  if (isEnabled('openai')) {
    const w = windowsOf(providerLimits.openai ?? {});
    if (w.length > 0) {
      otherProviders.push({ name: 'Codex (OpenAI)', windows: w });
    }
  }
  if (isEnabled('gemini')) {
    const w = windowsOf(providerLimits.gemini ?? {});
    if (w.length > 0) {
      otherProviders.push({ name: 'Gemini CLI', windows: w });
    }
  }

  const inactiveProviders = providers.filter((p) => p.id !== 'claude' && p.installed && !p.enabled);
  const claudeFallback = windowsOf(limits);

  return (
    <Dialog
      onClose={closeUsage}
      title={
        <>
          <Gauge size={20} />
          Usage
          <span className={styles.updated}>
            {report ? `bijgewerkt ${new Date(report.fetchedAt).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}` : ''}
          </span>
          <Icoonknop maat={32} aria-label="Vernieuwen" title="Vernieuwen" onClick={() => send({ type: 'usage' })}>
            <RefreshCw size={16} />
          </Icoonknop>
        </>
      }
    >
      <h3 className={styles.heading}>Claude</h3>
      {!report && claudeFallback.length === 0 && <p className={styles.empty}>Laden…</p>}
      {report && (
        <ul className={styles.windows}>
          {report.windows.map((w) => (
            <WindowCard
              key={w.label}
              label={w.label}
              percentage={w.percentage}
              resetsAt={w.resetsAt}
              resetsText={w.resets}
              duration={durationForClaudeLabel(w.label)}
              now={now}
            />
          ))}
        </ul>
      )}
      {!report && claudeFallback.length > 0 && (
        <ul className={styles.windows}>
          {claudeFallback.map((w) => (
            <WindowCard
              key={w.label}
              label={w.longLabel}
              percentage={w.window.percentage}
              resetsAt={w.window.resetsAt}
              duration={w.duration}
              now={now}
            />
          ))}
        </ul>
      )}

      {otherProviders.map((provider) => (
        <div key={provider.name} className={styles.providerBlock}>
          <h3 className={styles.heading}>{provider.name}</h3>
          <ul className={styles.windows}>
            {provider.windows.map((w) => (
              <WindowCard
                key={w.label}
                label={w.longLabel}
                percentage={w.window.percentage}
                resetsAt={w.window.resetsAt}
                duration={w.duration}
                now={now}
              />
            ))}
          </ul>
        </div>
      ))}

      {inactiveProviders.length > 0 && (
        <div className={styles.inactive}>
          {inactiveProviders.map((p) => (
            <Chip key={p.id} toon="neutraal" titel={p.reason}>
              {p.label}: uitgeschakeld
            </Chip>
          ))}
        </div>
      )}

      {report && (
        <>
          {report.sections.length > 0 && <h3 className={`${styles.heading} ${styles.contextHeading}`}>Waar gaat je Claude-usage heen?</h3>}
          {report.sections.map((section) => (
            <section key={section.title} className={styles.section}>
              <h4 className={styles.sectionTitle}>{section.title}</h4>
              <ul className={styles.contributors}>
                {section.items.map((c) => (
                  <li key={c.text}>
                    <span className={styles.contribPct}>{c.percentage}%</span>
                    <span className={styles.contribBar}>
                      <span style={{ width: `${Math.min(100, c.percentage)}%` }} />
                    </span>
                    <span className={styles.contribText}>{c.text}</span>
                  </li>
                ))}
              </ul>
              {section.tops.length > 0 && (
                <ul className={styles.tops}>
                  {section.tops.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          {report.notes.length > 0 && (
            <ul className={styles.notes}>
              {report.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <ContextCosts />
    </Dialog>
  );
};

export default UsagePanel;
