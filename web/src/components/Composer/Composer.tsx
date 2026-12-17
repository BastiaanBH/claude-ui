import { localCommands, runLocalCommand } from '../../localCommands';
import { ArrowUp, Clock, Loader2, Mic, Paperclip, Plus, Quote, Square, X } from 'lucide-react';
import { ChangeEvent, ClipboardEvent, DragEvent, ReactNode, FormEvent, KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Attachment } from '../../../../shared/protocol';
import { native, NativeFile } from '../../native';
import {
  addUserItem,
  answerQuestion,
  clearConversation,
  clearQuote,
  clearTerminalHint,
  enqueue,
  getTab,
  notify,
  openTerminal,
  openUsage,
  refreshMcpAfterLogin,
  runShellCommand,
  send,
  sendNow,
  setLastSent,
  setManageOpen,
  stop,
  useApp,
  useStore,
} from '../../store';
import { Chip, Knop } from '../../vertex';
import { jumpToQuote } from '../../quoteJump';
import { loadModel, Recording, startRecording, transcribe } from '../../speech/dictation';
import ImagePreview from '../ui/ImagePreview';
import styles from './Composer.module.scss';
import ModeControl from './ModeControl';
import ModelControls from './ModelControls';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

type PendingAttachment = Attachment & { size: number; preview?: string };

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const readAttachment = async (file: File): Promise<PendingAttachment | null> => {
  if (file.size === 0) {
    notify(`${file.name || 'Het bestand'} is leeg en wordt niet meegestuurd.`);
    return null;
  }
  if (file.size > MAX_FILE_BYTES) {
    notify(`${file.name} is te groot (max 100 MB).`);
    return null;
  }
  if (IMAGE_TYPES.includes(file.type)) {
    const dataUrl = await readDataUrl(file);
    const extension = file.type.split('/')[1];
    const name = file.name && file.name !== 'image.png' ? file.name : `plakken-${Date.now()}.${extension}`;
    return { name, kind: 'image', mediaType: file.type, data: dataUrl.split(',')[1], size: file.size, preview: dataUrl };
  }
  if (file.size <= MAX_TEXT_BYTES) {
    const text = await file.text();
    if (!text.includes('\u0000') && !text.includes('\uFFFD')) {
      return { name: file.name, kind: 'text', mediaType: file.type || 'text/plain', data: text, size: file.size };
    }
  }
  const dataUrl = await readDataUrl(file);
  return {
    name: file.name,
    kind: 'file',
    mediaType: file.type || 'application/octet-stream',
    data: dataUrl.split(',')[1] ?? '',
    size: file.size,
  };
};

// Bestandsbeheerders zetten gekopieerde bestanden als file://-uri's op het klembord; de browser mag die niet lezen.
const pathsFromUriList = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('file://'))
    .map((uri) => decodeURIComponent(new URL(uri).pathname));

const formatSize = (bytes: number) =>
  bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`;

/** Ligt de positie binnen een ```codeblok (oneven aantal fences ervoor)? */
const inCodeBlock = (text: string, position: number) => ((text.slice(0, position).match(/```/g) ?? []).length % 2) === 1;

/**
 * Opmaak voor de spiegel achter het invoerveld. Alleen kleur en achtergrond, geen ander lettertype of andere maat: de tekens
 * moeten precies onder die van het invoerveld blijven staan.
 */
const opmaak = (text: string): ReactNode[] => {
  const parts: ReactNode[] = [];
  let key = 0;
  const inline = (chunk: string) => {
    let last = 0;
    for (const match of chunk.matchAll(/`[^`\n]+`/g)) {
      parts.push(chunk.slice(last, match.index));
      parts.push(
        <span key={key++} className={styles.mdCode}>
          <span className={styles.mdTeken}>`</span>
          {match[0].slice(1, -1)}
          <span className={styles.mdTeken}>`</span>
        </span>,
      );
      last = (match.index ?? 0) + match[0].length;
    }
    parts.push(chunk.slice(last));
  };
  let last = 0;
  for (const match of text.matchAll(/```[\s\S]*?(```|$)/g)) {
    inline(text.slice(last, match.index));
    parts.push(
      <span key={key++} className={styles.mdBlok}>
        {match[0]}
      </span>,
    );
    last = (match.index ?? 0) + match[0].length;
  }
  inline(text.slice(last));
  // Een lege laatste regel krijgt anders geen hoogte.
  parts.push('\u200b');
  return parts;
};

const Composer = () => {
  const cwd = useStore((s) => s.cwd);
  const running = useStore((s) => s.running);
  const terminalHint = useStore((s) => s.terminalHint);
  const promptSuggestion = useStore((s) => s.promptSuggestion);
  const terminalAvailable = useApp((s) => s.terminalAvailable);
  const connected = useStore((s) => s.connected);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [previewing, setPreviewing] = useState<PendingAttachment | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const spiegelRef = useRef<HTMLDivElement>(null);
  const lastEscape = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queue = useStore((s) => s.queue);
  const blocked = useApp((s) => s.previewOpen > 0);
  const canSend = Boolean(cwd) && !blocked && connected && (text.trim().length > 0 || attachments.length > 0);
  const activeId = useApp((s) => s.activeId);
  const pickerOpen = useApp((s) => s.picker !== null);
  const manageOpen = useApp((s) => s.manageOpen);
  const hasPermission = useStore((s) => s.permissions.length > 0);
  const questions = useStore((s) => s.questions);
  const hasQuestions = questions.length > 0;
  const commands = useStore((s) => s.manage?.commands);
  const hasManage = useStore((s) => s.manage !== null);
  const quote = useApp((s) => s.quote);
  const speechLanguage = useApp((s) => s.speechLanguage);
  const speechModel = useApp((s) => s.speechModel);
  const [dictation, setDictation] = useState<'idle' | 'recording' | 'working'>('idle');
  const [dictationStatus, setDictationStatus] = useState('');
  const [quotes, setQuotes] = useState<string[]>([]);
  // Pijl omhoog/omlaag in een leeg (of teruggehaald) invoerveld: eerdere berichten uit deze chat, nieuwste eerst.
  const chatItems = useStore((s) => s.items);
  const sentTexts = useMemo(() => chatItems.flatMap((i) => (i.kind === 'user' && i.text ? [i.text] : [])), [chatItems]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const recording = useRef<Recording | null>(null);
  const drafts = useRef(new Map<number, { text: string; attachments: PendingAttachment[]; quotes: string[] }>());
  const shownTab = useRef(activeId);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestDismissed, setSuggestDismissed] = useState(false);

  const focus = () => {
    const el = textareaRef.current;
    if (el && !el.disabled) {
      el.focus();
    }
  };

  // Geselecteerde chattekst komt als citaatkaart boven het invoerveld; bij het versturen gaat hij als blockquote mee.
  useEffect(() => {
    if (quote === null) {
      return;
    }
    setQuotes((current) => [...current, quote]);
    clearQuote();
    requestAnimationFrame(focus);
  }, [quote]);

  // Concept per tabblad bewaren en terugzetten bij het wisselen.
  useEffect(() => {
    if (shownTab.current !== activeId) {
      drafts.current.set(shownTab.current, { text, attachments, quotes });
      const draft = drafts.current.get(activeId);
      setText(draft?.text ?? '');
      setAttachments(draft?.attachments ?? []);
      setQuotes(draft?.quotes ?? []);
      shownTab.current = activeId;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Focus zo veel mogelijk terug naar het invoerveld: na wisselen, na dialogen, na klikken op knoppen en bij typen.
  useEffect(() => {
    if (!pickerOpen && !manageOpen && !hasPermission && !blocked) {
      requestAnimationFrame(focus);
    }
  }, [activeId, pickerOpen, manageOpen, hasPermission, blocked, cwd, running]);

  useEffect(() => {
    const isEditable = (el: Element | null) =>
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      Boolean((el as HTMLElement | null)?.isContentEditable);
    const canSteal = () =>
      !document.querySelector('[role=dialog], [role=listbox]') &&
      !isEditable(document.activeElement) &&
      !window.getSelection()?.toString();
    const handleClick = () => setTimeout(() => canSteal() && focus(), 0);
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && canSteal()) {
        focus();
      }
    };
    // Esc onderbreekt Claude (zoals in Claude Code), behalve als Esc al iets anders sluit: een venster, de zoekbalk, een lijst.
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        getTab(useApp.getState().activeId)?.store.getState().running &&
        !document.querySelector('[role=dialog], [role=listbox], [role=search]') &&
        !(event.target as Element | null)?.closest?.('.xterm')
      ) {
        stop();
      }
    };
    const handleInsert = (event: Event) => {
      const value = (event as CustomEvent<string>).detail;
      setText((current) => (current.trim() ? `${current} ${value}` : value));
      setTimeout(focus, 0);
    };
    window.addEventListener('click', handleClick);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('keydown', handleEscape);
    window.addEventListener('composer-insert', handleInsert);
    window.addEventListener('composer-focus', focus);
    return () => {
      window.removeEventListener('click', handleClick);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('keydown', handleEscape);
      window.removeEventListener('composer-insert', handleInsert);
      window.removeEventListener('composer-focus', focus);
    };
  }, []);

  // Slash-commands aanvullen zoals in Claude Code.
  const slash = text.match(/^\/(\S*)$/);
  useEffect(() => {
    if (slash && !hasManage && cwd) {
      send({ type: 'manage' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(slash), hasManage, cwd]);
  const baseCommands = commands ?? [];
  const suggestions =
    slash && !suggestDismissed
      ? [...baseCommands, ...localCommands.filter((l) => !baseCommands.some((c) => c.name === l.name))]
          .filter((c) => c.name.toLowerCase().startsWith(slash[1].toLowerCase()))
          .slice(0, 8)
      : [];
  const complete = (name: string) => {
    setText(`/${name} `);
    setSuggestIndex(0);
    focus();
  };



  useLayoutEffect(() => {
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) {
      return;
    }
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    }
  }, [text, promptSuggestion]);

  const addFiles = async (files: File[]) => {
    const read = await Promise.all(files.map(readAttachment));
    setAttachments((current) => [...current, ...read.filter((a) => a !== null)]);
  };

  const addNative = (results: NativeFile[]) => {
    const files = results.filter((r) => r.kind !== 'path');
    const paths = results.flatMap((r) => (r.kind === 'path' ? [r.path] : []));
    setAttachments((current) => [
      ...current,
      ...files.map((f) => (f.kind === 'image' ? { ...f, preview: `data:${f.mediaType};base64,${f.data}` } : f)),
    ]);
    if (paths.length > 0) {
      insertText(paths.join(' '));
    }
  };

  // Dicteren: opnemen, met Whisper (lokaal) omzetten en de tekst op de cursor in het veld zetten.
  const toggleDictation = async () => {
    if (dictation === 'working') {
      return;
    }
    if (dictation === 'recording') {
      const current = recording.current;
      recording.current = null;
      setDictation('working');
      setDictationStatus('Omzetten…');
      try {
        const audio = await current!.stop();
        const spoken = await transcribe(audio, speechModel, speechLanguage, (percent) => setDictationStatus(`Spraakmodel downloaden… ${percent}%`));
        if (spoken) {
          const el = textareaRef.current;
          const before = el ? text.slice(0, el.selectionStart) : text;
          insertText(`${before && !/\s$/.test(before) ? ' ' : ''}${spoken}`);
        } else {
          notify('Ik heb niets verstaan.');
        }
      } catch (error) {
        notify(`Dicteren mislukt: ${error instanceof Error ? error.message : String(error)}`);
      }
      setDictation('idle');
      setDictationStatus('');
      focus();
      return;
    }
    try {
      recording.current = await startRecording();
      setDictation('recording');
      setDictationStatus('Aan het opnemen… klik om te stoppen');
      // Het model alvast laden (de eerste keer downloaden), zodat het omzetten straks direct kan.
      void loadModel(speechModel, (percent) => setDictationStatus(`Spraakmodel downloaden… ${percent}%`))
        .then(() => setDictationStatus((s) => (s.startsWith('Spraakmodel') ? 'Aan het opnemen… klik om te stoppen' : s)))
        .catch(() => undefined);
    } catch (error) {
      notify(`Microfoon niet beschikbaar: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const insertText = (value: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + value + text.slice(end));
  };

  const submit = (event?: FormEvent, forceNow = false) => {
    event?.preventDefault();
    if (!canSend) {
      return;
    }
    const trimmed = text.trim();
    // Commando's die de app zelf afhandelt; de rest gaat naar Claude Code.
    const local = (() => {
      if (trimmed === '/usage') {
        openUsage();
        return true;
      }
      if (runLocalCommand(trimmed)) {
        return true;
      }
      if (trimmed === '/mcp') {
        setManageOpen(true);
        return true;
      }
      if (trimmed === '/clear') {
        clearConversation();
        return true;
      }
      const setting = trimmed.match(/^\/(model|effort|advisor)\s+(\S+)$/);
      if (setting) {
        if (setting[1] === 'model') {
          send({ type: 'set_model', model: setting[2] });
          return true;
        }
        if (setting[1] === 'effort') {
          send({ type: 'set_effort', effort: setting[2] as never });
          return true;
        }
        const choice = setting[2].toLowerCase();
        if (choice === 'off' || choice === 'opus' || choice === 'fable' || choice === 'sonnet') {
          send({ type: 'set_advisor', advisor: choice === 'off' ? null : choice });
          notify(choice === 'off' ? 'Advisor uitgezet.' : `Advisor ingesteld op ${choice}.`);
        } else {
          notify('Gebruik: /advisor <opus|fable|sonnet|off>');
        }
        return true;
      }
      if (trimmed.startsWith('!') && trimmed.length > 1 && attachments.length === 0) {
        runShellCommand(trimmed.slice(1).trim());
        return true;
      }
      return false;
    })();
    if (local) {
      setText('');
      focus();
      return;
    }
    const quoted = quotes.map((q) => q.split('\n').map((line) => `> ${line}`).join('\n')).join('\n\n');
    const message = `${quoted ? `${quoted}\n\n` : ''}${text.trim() || 'Bekijk de bijlage(n).'}`;
    const payload = attachments.map(({ size: _s, preview: _p, ...a }) => a);
    if (hasQuestions) {
      for (const q of questions) {
        answerQuestion(q.id, null, true);
      }
      send({ type: 'send', text: message, attachments: payload, force: true });
      setLastSent({ text: message, attachments: payload });
      addUserItem(message, payload);
    } else if (forceNow && running) {
      sendNow(message, payload);
    } else if (running || queue.length > 0) {
      enqueue(message, payload);
    } else {
      send({ type: 'send', text: message, attachments: payload });
      setLastSent({ text: message, attachments: payload });
      addUserItem(message, payload);
    }
    setText('');
    setAttachments([]);
    setQuotes([]);
    focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Twee keer snel Esc maakt het invoerveld leeg, zoals in Claude Code.
    if (event.key === 'Escape' && !event.repeat) {
      const now = Date.now();
      if (text && now - lastEscape.current < 500) {
        event.preventDefault();
        lastEscape.current = 0;
        setText('');
        setHistoryIndex(null);
        return;
      }
      lastEscape.current = now;
    }
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setSuggestIndex((i) => (i + step + suggestions.length) % suggestions.length);
        return;
      }
      if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) {
        const pick = suggestions[Math.min(suggestIndex, suggestions.length - 1)];
        if (event.key === 'Tab' || `/${pick.name}` !== text.trim()) {
          event.preventDefault();
          complete(pick.name);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSuggestDismissed(true);
        return;
      }
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const browsing = historyIndex !== null && text === sentTexts[sentTexts.length - 1 - historyIndex];
      if ((text === '' || browsing) && sentTexts.length > 0) {
        const next = event.key === 'ArrowUp' ? Math.min((browsing ? historyIndex : -1) + 1, sentTexts.length - 1) : (browsing ? historyIndex : 0) - 1;
        if (event.key === 'ArrowDown' && !browsing) {
          return;
        }
        event.preventDefault();
        setHistoryIndex(next < 0 ? null : next);
        setText(next < 0 ? '' : sentTexts[sentTexts.length - 1 - next]);
        return;
      }
    }
    if (event.key === 'Tab' && !event.shiftKey && !text && promptSuggestion) {
      event.preventDefault();
      setText(promptSuggestion);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
      const mod = native?.platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (mod) {
        submit(event, true);
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        return;
      }
      // In een codeblok is Enter een nieuwe regel; versturen kan weer na de afsluitende ```.
      if (inCodeBlock(text, event.currentTarget.selectionStart)) {
        return;
      }
      submit(event, false);
    }
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const el = event.target;
    const caret = el.selectionStart;
    let value = el.value;
    // Drie backticks getypt (niet geplakt, geen vierde): direct een codeblok openen met de cursor erin.
    if (value.length === text.length + 1 && value.slice(caret - 3, caret) === '```' && value[caret - 4] !== '`' && !inCodeBlock(value, caret - 3)) {
      const before = value.slice(0, caret - 3);
      const prefix = before && !before.endsWith('\n') ? '\n' : '';
      value = `${before}${prefix}\`\`\`\n\n\`\`\`${value.slice(caret)}`;
      const position = before.length + prefix.length + 4;
      requestAnimationFrame(() => el.setSelectionRange(position, position));
    }
    setText(value);
    setSuggestIndex(0);
    setSuggestDismissed(false);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (files.length > 0) {
      event.preventDefault();
      if (native && files.some((f) => f.size === 0)) {
        // Op Windows kan de browser een bestand uit WSL of een netwerkmap niet lezen en geeft hij 0 bytes; de app leest het zelf.
        void native.readClipboardFiles().then((results) => (results.length ? addNative(results) : notify('Plakken mislukt: het bestand op het klembord is leeg of onleesbaar.')));
      } else {
        void addFiles(files);
      }
      return;
    }
    const plain = event.clipboardData.getData('text');
    const paths = pathsFromUriList(event.clipboardData.getData('text/uri-list') || plain);
    if (native && (paths.length > 0 || !plain)) {
      // Gekopieerde bestanden uit de bestandsbeheerder: de app leest ze zelf in.
      event.preventDefault();
      void native.readClipboardFiles().then((results) => (results.length ? addNative(results) : insertText(paths.join(' '))));
      return;
    }
    if (paths.length > 0) {
      event.preventDefault();
      insertText(paths.join(' '));
    }
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void (native ? native.readDroppedFiles(files).then(addNative) : addFiles(files));
      return;
    }
    const paths = pathsFromUriList(event.dataTransfer.getData('text/uri-list'));
    if (paths.length > 0) {
      insertText(paths.join(' '));
    }
  };

  return (
    <form
      className={styles.wrapper}
      onSubmit={submit}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {terminalHint && (
        <div className={styles.hint}>
          <span>
            <code>{terminalHint}</code> werkt alleen interactief.
          </span>
          {terminalAvailable && (
            <Knop
              variant="tertiair"
              maat="s"
              onClick={() => {
                openTerminal([terminalHint], terminalHint.startsWith('/mcp') ? refreshMcpAfterLogin : undefined);
                clearTerminalHint();
              }}
            >
              Openen in terminal
            </Knop>
          )}
          <button type="button" className={styles.miniKnop} onClick={clearTerminalHint} aria-label="Sluiten">
            <X size={14} />
          </button>
        </div>
      )}
      <div className={[styles.box, dragging && styles.dragging, text.startsWith('!') && styles.shellMode].filter(Boolean).join(' ')}>
        {quotes.length > 0 && (
          <div className={styles.quotes}>
            {quotes.map((q, index) => (
              <div key={index} className={styles.quoteCard}>
                <Quote size={14} className={styles.quoteIcon} />
                <span className={styles.quoteText} title="Ga naar het oorspronkelijke bericht" onClick={() => jumpToQuote(q)}>
                  {q}
                </span>
                <button type="button" className={styles.miniKnop} onClick={() => setQuotes((all) => all.filter((_, i) => i !== index))} aria-label="Citaat verwijderen">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachments.length > 0 && (
          <div className={styles.chips}>
            {attachments.map((a, index) => (
              <Chip key={`${a.name}-${index}`} titel={a.name}>
                {a.preview ? (
                  <button type="button" className={styles.chipOpen} onClick={() => setPreviewing(a)} aria-label={`${a.name} bekijken`}>
                    <img src={a.preview} alt="" />
                    <span className={styles.chipName}>{a.name}</span>
                  </button>
                ) : (
                  <>
                    <Paperclip size={12} />
                    <span className={styles.chipName}>{a.name}</span>
                  </>
                )}
                <span className={styles.chipSize}>{formatSize(a.size)}</span>
                <button
                  type="button"
                  className={styles.miniKnop}
                  aria-label={`${a.name} verwijderen`}
                  onClick={() => setAttachments((current) => current.filter((_, i) => i !== index))}
                >
                  <X size={12} />
                </button>
              </Chip>
            ))}
          </div>
        )}
        {suggestions.length > 0 && (
          <ul className={styles.suggestions} role="listbox">
            {suggestions.map((c, index) => (
              <li key={c.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === suggestIndex}
                  className={index === suggestIndex ? styles.suggestionActive : undefined}
                  onMouseEnter={() => setSuggestIndex(index)}
                  onClick={() => complete(c.name)}
                >
                  <span className={styles.suggestionName}>/{c.name}</span>
                  <span className={styles.suggestionDesc}>{c.description}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className={styles.invoerRij}>
          <div className={styles.editor}>
          {/* Zelfde tekst achter het (doorzichtige) invoerveld, met `code` en ```codeblokken``` opgemaakt. */}
          <div ref={spiegelRef} className={styles.spiegel} aria-hidden>
            {opmaak(text)}
          </div>
          <textarea
            ref={textareaRef}
            rows={1}
            aria-label="Bericht aan Claude"
            title={`Enter versturen (in wachtrij als Claude bezig is), ${native?.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Enter direct versturen, Shift+Enter nieuwe regel, Ctrl+V plakken, ! voor een shell-commando`}
            placeholder={
              !cwd
                ? 'Kies eerst een project'
                : hasQuestions
                  ? 'Of typ een bericht over deze vraag…'
                  : running
                    ? `In wachtrij (Enter) of direct versturen (${native?.platform === 'darwin' ? '⌘' : 'Ctrl'}+Enter)…`
                    : promptSuggestion
                      ? `${promptSuggestion}  ⇥ Tab`
                      : 'Bericht…'
            }
            value={text}
            disabled={!cwd || blocked}
            onChange={handleChange}
            onScroll={(event) => {
              if (spiegelRef.current) {
                spiegelRef.current.scrollTop = event.currentTarget.scrollTop;
              }
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
          </div>
        </div>
        <div className={styles.actions}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              void addFiles(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
          <button type="button" className={styles.kaleKnop} aria-label="Bestand toevoegen" title="Bestand toevoegen" disabled={!cwd} onClick={() => fileInputRef.current?.click()}>
            <Plus size={16} />
          </button>
          <button
            type="button"
            className={[styles.kaleKnop, dictation === 'recording' && styles.recording].filter(Boolean).join(' ')}
            aria-label={dictation === 'recording' ? 'Stoppen met dicteren' : 'Dicteren'}
            title={dictation === 'recording' ? 'Stoppen en omzetten naar tekst' : 'Dicteren (spraak naar tekst)'}
            disabled={dictation === 'working'}
            onClick={() => void toggleDictation()}
          >
            {dictation === 'working' ? <Loader2 size={16} className={styles.spin} /> : dictation === 'recording' ? <Square size={14} /> : <Mic size={16} />}
          </button>
          {dictationStatus && <span className={styles.dictationStatus}>{dictationStatus}</span>}
          <span className={styles.spacer} />
          <ModeControl />
          <ModelControls />
          {running && (
            <button type="button" className={styles.stopKnop} onClick={() => stop()} aria-label="Stoppen" title="Stoppen">
              <Square size={12} />
            </button>
          )}
          <button
            type="submit"
            className={styles.verstuurKnop}
            aria-label={running && !hasQuestions ? 'In wachtrij zetten' : 'Versturen'}
            title={running && !hasQuestions ? `In wachtrij zetten (of ${native?.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Enter om direct te versturen)` : 'Versturen'}
            disabled={!canSend}
          >
            {running && !hasQuestions ? <Clock size={14} /> : <ArrowUp size={15} />}
          </button>
        </div>
      </div>
      {previewing?.preview && (
        <ImagePreview src={previewing.preview} name={previewing.name} onClose={() => setPreviewing(null)} />
      )}
    </form>
  );
};

export default Composer;
