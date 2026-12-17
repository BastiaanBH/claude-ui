import { Check, ChevronDown, ChevronRight, ChevronUp, Copy, FolderGit2, Layers, Loader2, Paperclip, X, Zap } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import type { ChatItem, ToolItem } from '../../../../shared/protocol';
import { native } from '../../native';
import { dequeue, imageUrls, prioritize, TabIdContext, useApp, useTabState } from '../../store';
import ImagePreview from '../ui/ImagePreview';
import Markdown from '../Markdown/Markdown';
import ChatSearch from './ChatSearch';
import QuoteButton from './QuoteButton';
import Poppetje from '../Poppetje/Poppetje';
import QuestionDialog from '../QuestionDialog/QuestionDialog';
import ToolCard from '../ToolCard/ToolCard';
import { Chip, Knop } from '../../vertex';
import styles from './ChatView.module.scss';

const USER_COLLAPSE_PX = 220;

/** Meegestuurde afbeeldingen als miniaturen; klik voor groot. */
const ChatImages = ({ images }: { images: string[] }) => {
  const [big, setBig] = useState<string | null>(null);
  return (
    <>
      <div className={styles.images}>
        {images.map((src, index) => (
          <img key={index} src={src} alt="Bijlage" onClick={() => setBig(src)} />
        ))}
      </div>
      {big && <ImagePreview src={big} name="Bijlage" onClose={() => setBig(null)} />}
    </>
  );
};

/** Gebruikersbericht; lange teksten worden standaard ingeklapt met fade-out en een knop om uit te klappen. */
const UserText = ({ text, jumpToQuotes }: { text: string; jumpToQuotes?: boolean }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return undefined;
    }
    const measure = () => setOverflow(el.scrollHeight > USER_COLLAPSE_PX + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);

  const collapsed = overflow && !expanded;

  return (
    <>
      <div
        ref={ref}
        className={collapsed ? `${styles.userText} ${styles.userTextCollapsed}` : styles.userText}
        data-quotable
      >
        <Markdown text={text} jumpToQuotes={jumpToQuotes} />
      </div>
      {overflow && (
        <button type="button" className={styles.expandButton} onClick={() => setExpanded((e) => !e)}>
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          <span>{expanded ? 'Minder tonen' : 'Meer tonen'}</span>
        </button>
      )}
    </>
  );
};

const AssistantMessage = ({ text, streaming }: { text: string; streaming?: boolean }) => {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div data-quotable className={streaming ? `${styles.assistant} ${styles.streaming}` : styles.assistant}>
      <Markdown text={text} />
      {!streaming && text.trim().length > 0 && (
        <div className={styles.assistantActions}>
          <button type="button" className={styles.copyButton} onClick={copy} title={copied ? 'Gekopieerd' : 'Antwoord kopiëren'}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Gekopieerd' : 'Kopiëren'}</span>
          </button>
        </div>
      )}
    </div>
  );
};

const summarizeToolGroup = (tools: ToolItem[]) => {
  const counts = new Map<string, { count: number; format: (n: number) => string }>();
  const add = (key: string, format: (n: number) => string) => {
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { count: 1, format });
    }
  };

  for (const tool of tools) {
    if (tool.name === 'Bash' || tool.name === 'BashOutput') {
      add('bash', (n) => (n === 1 ? '1 commando' : `${n} commando's`));
    } else if (tool.name === 'Read') {
      add('read', (n) => (n === 1 ? '1 bestand gelezen' : `${n} bestanden gelezen`));
    } else if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'FileChange'].includes(tool.name)) {
      add('edit', (n) => (n === 1 ? '1 bestand bewerkt' : `${n} bestanden bewerkt`));
    } else if (['Grep', 'Glob'].includes(tool.name)) {
      add('search', (n) => (n === 1 ? '1 zoekactie' : `${n} zoekacties`));
    } else if (['WebFetch', 'WebSearch'].includes(tool.name)) {
      add('web', (n) => (n === 1 ? '1 webactie' : `${n} webacties`));
    } else if (tool.name === 'TodoWrite') {
      add('todo', (n) => (n === 1 ? 'takenlijst bijgewerkt' : `takenlijst ${n}× bijgewerkt`));
    } else if (tool.name === 'Agent' || tool.name === 'Task') {
      add('agent', (n) => (n === 1 ? '1 subagent' : `${n} subagents`));
    } else {
      const mcp = tool.name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
      if (mcp) {
        const plugin = mcp[1];
        add(`mcp:${plugin}`, (n) => `${plugin} ${n}×`);
      } else {
        add(`other:${tool.name}`, (n) => (n === 1 ? tool.name : `${tool.name} ${n}×`));
      }
    }
  }

  return [...counts.values()].map(({ count, format }) => format(count)).join(', ');
};

const ToolGroup = ({ tools }: { tools: ToolItem[] }) => (
  <details className={styles.toolGroup}>
    <summary className={styles.toolGroupHeader}>
      <ChevronRight size={12} className={styles.toolGroupChevron} />
      <Layers size={12} className={styles.toolGroupIcon} />
      <span className={styles.toolGroupSummary}>{summarizeToolGroup(tools)}</span>
      <span className={styles.toolGroupCount}>{tools.length} stappen</span>
    </summary>
    <div className={styles.toolGroupBody}>{tools.map((tool) => <ToolCard key={tool.id} tool={tool} />)}</div>
  </details>
);

type GroupedEntry = ChatItem | { kind: 'tool_group'; id: string; tools: ToolItem[] };

const canCollapseTool = (item: ChatItem, pendingIds: Set<string>): item is ToolItem =>
  item.kind === 'tool' && item.done && !item.isError && item.name !== 'AskUserQuestion' && !pendingIds.has(item.id);

const groupItems = (items: ChatItem[], running: boolean, pendingIds: Set<string>): GroupedEntry[] => {
  let collapseBefore = items.length;
  if (running) {
    collapseBefore = -1;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].kind === 'user') {
        collapseBefore = i;
        break;
      }
    }
  }
  const result: GroupedEntry[] = [];
  let buffer: ToolItem[] = [];
  const flush = () => {
    if (buffer.length >= 2) {
      result.push({ kind: 'tool_group', id: `group-${buffer[0].id}`, tools: buffer });
    } else if (buffer.length === 1) {
      result.push(buffer[0]);
    }
    buffer = [];
  };
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (i < collapseBefore && canCollapseTool(item, pendingIds)) {
      buffer.push(item);
    } else {
      flush();
      result.push(item);
    }
  }
  flush();
  return result;
};

export const renderItem = (item: ChatItem) => {
  switch (item.kind) {
    case 'user':
      return (
        <div key={item.id} className={styles.user}>
          {item.text && <UserText text={item.text} jumpToQuotes />}
          {item.images && item.images.length > 0 && <ChatImages images={item.images} />}
          {item.attachments.length > 0 && (
            <div className={styles.attachments}>
              {item.attachments.map((name, index) => (
                <Chip key={index}>
                  <Paperclip size={12} />
                  {name}
                </Chip>
              ))}
            </div>
          )}
        </div>
      );
    case 'assistant':
      return <AssistantMessage key={item.id} text={item.text} streaming={item.streaming} />;
    case 'tool':
      return <ToolCard key={item.id} tool={item} />;
    case 'marker':
      return (
        <div key={item.id} className={styles.marker}>
          {item.text}
        </div>
      );
  }
};

/** Eén per tabblad; blijft opgebouwd als je wisselt, zodat terugwisselen direct is. */
const ChatView = ({ tabId, active }: { tabId: number; active: boolean }) => {
  const items = useTabState(tabId, (s) => s.items);
  const running = useTabState(tabId, (s) => s.running);
  const cwd = useTabState(tabId, (s) => s.cwd);
  const queue = useTabState(tabId, (s) => s.queue);
  const permissions = useTabState(tabId, (s) => s.permissions);
  const hasQuestion = useTabState(tabId, (s) => s.questions.length > 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastClientHeight = useRef(0);
  const last = items[items.length - 1];
  const entries = useMemo(
    () => groupItems(items, running, new Set(permissions.map((p) => p.id))),
    [items, running, permissions],
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && (stick.current || last?.kind === 'user' || hasQuestion)) {
      el.scrollTop = el.scrollHeight;
      stick.current = true;
    }
  }, [items, running, last, queue.length, hasQuestion]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return undefined;
    }
    lastClientHeight.current = el.clientHeight;
    // Ook de inhoud volgen: afbeeldingen, codekleuring en dergelijke maken berichten pas na het tekenen hoger,
    // en dan moet een chat die onderaan stond daar blijven.
    const observer = new ResizeObserver(() => {
      lastClientHeight.current = el.clientHeight;
      if (stick.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    observer.observe(el);
    if (innerRef.current) {
      observer.observe(innerRef.current);
    }
    return () => observer.disconnect();
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    // Als het venster zelf van hoogte veranderde (bv. de composer groeit tijdens het typen),
    // mag de bijbehorende scroll-event `stick` niet loslaten.
    if (el.clientHeight !== lastClientHeight.current) {
      lastClientHeight.current = el.clientHeight;
      if (stick.current) {
        el.scrollTop = el.scrollHeight;
      }
      return;
    }
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  return (
    <div
      ref={scrollRef}
      className={active ? styles.scroller : `${styles.scroller} ${styles.hidden}`}
      onScroll={handleScroll}
      aria-live={active ? 'polite' : 'off'}
      aria-hidden={!active}
      aria-busy={running}
    >
      <TabIdContext.Provider value={tabId}>
        <div ref={innerRef} className={styles.inner} data-chatkolom>
          {items.length === 0 && !running && (
            <div className={styles.empty}>
              {cwd ? (
                <>
                  <div className={styles.emptyTitle}>
                    <FolderGit2 size={18} />
                    <span>{cwd.split('/').pop() ?? cwd}</span>
                  </div>
                  <div className={styles.emptyPath}>{cwd}</div>
                  <div className={styles.emptyHint}>
                    Typ een vraag, <code>/</code> voor commando&apos;s of <code>!</code> voor een shell-commando.
                  </div>
                </>
              ) : (
                <div className={styles.emptyHint}>Kies eerst een project in de zijbalk.</div>
              )}
            </div>
          )}
          {entries.map((entry) =>
            entry.kind === 'tool_group' ? <ToolGroup key={entry.id} tools={entry.tools} /> : renderItem(entry),
          )}
          <QuestionDialog tabId={tabId} />
          <Poppetje tabId={tabId} actief={active} />
          {queue
            .filter((q) => !q.resumed)
            .map((q) => (
              <div key={`queued-${q.id}`} className={`${styles.user} ${styles.queued}`}>
                {q.text && <UserText text={q.text} />}
                <ChatImages images={imageUrls(q.attachments)} />
                {q.attachments.some((a) => a.kind !== 'image') && (
                  <div className={styles.attachments}>
                    {q.attachments
                      .filter((a) => a.kind !== 'image')
                      .map((a, index) => (
                        <Chip key={index}>
                          <Paperclip size={12} />
                          {a.name}
                        </Chip>
                      ))}
                  </div>
                )}
                <div className={styles.queuedBar}>
                  <span>In wachtrij</span>
                  <Knop
                    variant="tertiair"
                    maat="s"
                    icoon={<Zap size={14} />}
                    onClick={() => prioritize(q.id)}
                    title={`Claude onderbreken en dit bericht nu versturen (sneltoets: ${native?.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Enter)`}
                  >
                    Nu versturen
                  </Knop>
                  <button
                    type="button"
                    className={styles.dequeue}
                    onClick={() => dequeue(q.id)}
                    aria-label="Uit wachtrij halen"
                    title="Uit wachtrij halen"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            ))}
        </div>
      </TabIdContext.Provider>
    </div>
  );
};

/** Chatweergaven van alle bezochte tabbladen; een nieuw tabblad wordt op de achtergrond opgebouwd. */
export const ChatArea = () => {
  const tabIds = useApp((s) => s.tabIds);
  const activeId = useApp((s) => s.activeId);
  const [mounted, setMounted] = useState<number[]>([]);
  const [, startTransition] = useTransition();

  useEffect(() => {
    if (!mounted.includes(activeId)) {
      startTransition(() => setMounted((m) => (m.includes(activeId) ? m : [...m, activeId])));
    }
  }, [activeId, mounted]);

  const live = mounted.filter((id) => tabIds.includes(id));
  return (
    <div className={styles.area}>
      <QuoteButton />
      <ChatSearch />
      {live.map((id) => (
        <ChatView key={id} tabId={id} active={id === activeId} />
      ))}
      {!live.includes(activeId) && (
        <div className={styles.loading}>
          <Loader2 size={22} />
        </div>
      )}
    </div>
  );
};

export default ChatView;
