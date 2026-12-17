import { FolderGit2, MessageSquare, Plus, Search, Settings2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { ProviderId, SessionSummary } from '../../../../shared/protocol';
import { newSessionTab, openSession, previewSidebarWidth, setManageOpen, setPicker, setSidebarWidth, useStore } from '../../store';
import { Icoonknop, Segmentbalk, Zoekveld } from '../../vertex';
import styles from './SessionSidebar.module.scss';

const PROVIDER_BADGE: Partial<Record<ProviderId, { short: string; full: string; search: string }>> = {
  antigravity: { short: 'AG', full: 'Antigravity', search: 'antigravity agy gemini' },
  gemini: { short: 'Gem', full: 'Gemini CLI', search: 'gemini' },
  openai: { short: 'Codex', full: 'OpenAI Codex', search: 'openai codex gpt' },
};

const formatDate = (ms: number) => {
  const date = new Date(ms);
  return new Date().toDateString() === date.toDateString()
    ? date.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
};

const groupLabel = (ms: number, now: Date): string => {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (ms >= startOfToday) {
    return 'Vandaag';
  }
  if (ms >= startOfToday - day) {
    return 'Gisteren';
  }
  if (ms >= startOfToday - 6 * day) {
    return 'Deze week';
  }
  return 'Eerder';
};

const groupSessions = (items: SessionSummary[]) => {
  const now = new Date();
  const groups: Array<{ label: string; items: SessionSummary[] }> = [];
  for (const item of items) {
    const label = groupLabel(item.lastModified, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }
  return groups;
};

/** Binnen een datumgroep per repo, de repo met de nieuwste chat eerst (de lijst is al op datum gesorteerd). */
const byRepo = (items: SessionSummary[]) => {
  const repos = new Map<string, SessionSummary[]>();
  for (const item of items) {
    repos.set(item.repo, [...(repos.get(item.repo) ?? []), item]);
  }
  return [...repos];
};

const SessionSidebar = () => {
  const cwd = useStore((s) => s.cwd);
  const root = useStore((s) => s.root);
  const sessions = useStore((s) => s.sessions);
  const sessionId = useStore((s) => s.sessionId);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const currentRepo = cwd ? (root && cwd.startsWith(`${root}/`) ? cwd.slice(root.length + 1) : (cwd.split('/').pop() ?? cwd)) : null;
  const inProject = (dir: string) => dir === cwd;
  const showAll = scope === 'all' || !currentRepo;

  const term = search.trim().toLowerCase();
  const visible = sessions.filter((s) => {
    if (!showAll && !inProject(s.cwd)) {
      return false;
    }
    if (!term) {
      return true;
    }
    const providerTerms = s.provider ? (PROVIDER_BADGE[s.provider]?.search ?? s.provider) : 'claude';
    return (
      s.title.toLowerCase().includes(term) ||
      s.repo.toLowerCase().includes(term) ||
      providerTerms.includes(term)
    );
  });
  const groups = groupSessions(visible);

  return (
    <nav className={styles.sidebar} aria-label="Sessies">
      <div className={styles.top}>
        <button type="button" className={styles.project} onClick={() => setPicker('open')} title={cwd ?? ''}>
          <FolderGit2 size={15} />
          <span className={styles.projectName}>{currentRepo ?? 'Kies een project'}</span>
        </button>
        <Icoonknop maat={32} onClick={newSessionTab} disabled={!cwd} title="Nieuwe sessie" aria-label="Nieuwe sessie">
          <Plus size={15} />
        </Icoonknop>
        <Icoonknop
          maat={32}
          onClick={() => setManageOpen(true)}
          disabled={!cwd}
          title="Projectbeheer: MCP-servers, skills, agents, CLAUDE.md en toestemmingen"
          aria-label="Projectbeheer"
        >
          <Settings2 size={15} />
        </Icoonknop>
      </div>

      <div className={styles.tools}>
        <Segmentbalk
          vol
          label="Welke sessies"
          opties={[
            { waarde: 'project', label: 'Dit project' },
            { waarde: 'all', label: 'Alle repos' },
          ]}
          waarde={showAll ? 'all' : 'project'}
          // "Dit project" doet niets zonder project (was een uitgeschakelde knop).
          onKies={(waarde) => (waarde === 'all' || currentRepo) && setScope(waarde as 'project' | 'all')}
        />
        <Zoekveld
          icoon={<Search size={14} />}
          placeholder="Zoeken"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      <ul className={styles.list}>
        {visible.length === 0 && <li className={styles.empty}>Geen sessies</li>}
        {groups.map((group) => (
          <Fragment key={group.label}>
            <li className={styles.groupHeading} aria-hidden="true">
              {group.label}
            </li>
            {(showAll ? byRepo(group.items) : [['', group.items] as const]).map(([repo, items]) => (
              <Fragment key={repo}>
                {repo && (
                  <li className={styles.repoHeading} aria-hidden="true">
                    {repo}
                  </li>
                )}
                {items.map((session) => {
                  const badge = session.provider ? PROVIDER_BADGE[session.provider] : undefined;
                  return (
                    <li key={session.sessionId} className={repo ? styles.nested : undefined}>
                      <button
                        type="button"
                        className={session.sessionId === sessionId ? `${styles.item} ${styles.active}` : styles.item}
                        onClick={() => openSession(session)}
                        title={`${session.title}\n${badge ? `${badge.full} · ` : ''}${session.repo}${session.branch ? ` · ${session.branch}` : ''} · ${new Date(session.lastModified).toLocaleString('nl-NL')}`}
                      >
                        <MessageSquare size={14} className={styles.icon} />
                        <span className={styles.title}>{session.title || 'Zonder titel'}</span>
                        {badge && <span className={styles.provider}>{badge.short}</span>}
                        <span className={styles.date}>{formatDate(session.lastModified)}</span>
                      </button>
                    </li>
                  );
                })}
              </Fragment>
            ))}
          </Fragment>
        ))}
      </ul>
      <div
        className={styles.resizer}
        role="separator"
        aria-orientation="vertical"
        aria-label="Breedte van de zijbalk"
        onPointerDown={(event) => {
          event.preventDefault();
          const handle = event.currentTarget;
          handle.setPointerCapture(event.pointerId);
          const left = handle.parentElement!.getBoundingClientRect().left;
          let frame = 0;
          const move = (e: PointerEvent) => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => previewSidebarWidth(e.clientX - left));
          };
          const up = (e: PointerEvent) => {
            cancelAnimationFrame(frame);
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('pointerup', up);
            setSidebarWidth(e.clientX - left);
          };
          handle.addEventListener('pointermove', move);
          handle.addEventListener('pointerup', up);
        }}
      />
    </nav>
  );
};

export default SessionSidebar;
