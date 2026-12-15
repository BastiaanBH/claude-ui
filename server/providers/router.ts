import type { Attachment, Effort, LimitGroup, Limits, Mode, ProviderId, ProviderLimits } from '../../shared/protocol.js';
import { PROVIDER_LABELS, routable, type Candidate, type Tier } from './catalog.js';
import { canWrite } from './external.js';
import { benchmarkScore, type Category } from './benchmarks.js';
import { usedPercent } from './limits.js';

/** 0 = triviaal … 3 = complex; bepaalt tier en effort. */
type Level = 0 | 1 | 2 | 3;

const COMPLEX = /\b(refactor\w*|architect\w*|ontwerp\w*|migrat\w*|race.?condition|deadlock|security|beveilig\w*|performance|optimali\w+|debug\w*|root.?cause|oorzaak|review|plan\w*|strategie|schaal\w*|concurrency)\b/i;
const SIMPLE = /\b(typo|hernoem\w*|rename|uitleg\w*|leg uit|wat (is|doet|betekent)|waarom|vertaal\w*|samenvat\w*|commit.?message|formatteer\w*|kleur|tekst)\b/i;
const EDIT = /\b(pas .*aan|wijzig\w*|maak|bouw\w*|implementeer\w*|fix\w*|schrijf\w*|verwijder\w*|voeg .*toe|toevoegen|refactor\w*|migrat\w*|hernoem\w*|rename|update\w*|verplaats\w*)\b/i;

// Werk in de repo (bestanden lezen, zoeken, controleren): daar slaat een licht model stappen over of vergeet het dingen.
const REPO = /(\b[\w.-]+\/[\w./-]+|\.(ts|tsx|js|php|py|scss|ya?ml|json|md|sql|sh|twig|xml)\b|\b(lees|zoek|check\w*|controleer\w*|bekijk|analyseer|repo|codebase|bestand\w*|functie\w*|class\w*|endpoint\w*|api|tests?|logs?)\b)/i;

export type Task = {
  level: Level;
  /** Het bericht moet bestanden wijzigen of commando's draaien. */
  edits: boolean;
  /** Alleen Claude Code kent skills, MCP-servers, slash-commands en de CLAUDE.md-regels. */
  claudeOnly: boolean;
  /** Soort taak; bepaalt welke vals.ai-benchmarks tellen. */
  category: Category;
  reason: string;
};

const CODING = /\b(code|bug\w*|fix\w*|tests?|refactor\w*|migrat\w*|terminal|script\w*|commando\w*|deploy\w*|endpoint\w*|functie\w*|class\w*|compil\w*|build|stacktrace|exception|error)\b/i;
const DOCUMENTS = /\b(excel|xlsx|csv|pdf|docx?|document\w*|rapport\w*|tabel\w*|spreadsheet|data|cijfers|financ\w*)\b/i;
const RESEARCH = /\b(zoek uit|onderzo\w*|research|bronnen|vergelijk\w*|web|internet|juridisch|wetgeving)\b/i;

const CODE_PATH = /(\b[\w.-]+\/[\w./-]+|\.(ts|tsx|js|php|py|scss|ya?ml|json|sql|sh|twig|xml)\b)/i;

// Ontwerpwerk eerst, dan code (paden, codewoorden), dan documenten en onderzoek; overig werk in de repo telt als code, de rest als kennisvraag.
const DESIGN = /\b(design\w*|ontwerp\w*|ui|ux|layout|figma|scherm\w*|styl\w*|css|scss|huisstijl|visue\w*|mockup|wireframe|dashboard|pagina\w*|knop\w*|kleur\w*)\b/i;

const categorize = (text: string, attachments: Attachment[], repo: boolean): Category =>
  DESIGN.test(text)
    ? 'design'
    : CODE_PATH.test(text) || CODING.test(text)
    ? 'coding'
    : attachments.some((a) => a.kind === 'file') || DOCUMENTS.test(text)
      ? 'documents'
      : RESEARCH.test(text)
        ? 'research'
        : repo
          ? 'coding'
          : 'knowledge';

export const classify = (text: string, attachments: Attachment[], mode: Mode | null): Task => {
  const trimmed = text.trim();
  const edits = EDIT.test(trimmed) || /```|\.(ts|tsx|js|php|py|scss|yaml|json)\b/.test(trimmed);
  if (/^[/!]/.test(trimmed) || /\b(skill|mcp|subagent|jira|slack)\b/i.test(trimmed)) {
    return { level: 2, edits, claudeOnly: true, category: 'coding', reason: 'gebruikt skills, MCP of commando\'s van Claude Code' };
  }
  let score = 1;
  if (trimmed.length > 1500) {
    score += 2;
  } else if (trimmed.length > 400) {
    score += 1;
  } else if (trimmed.length < 80 && !edits) {
    score -= 1;
  }
  const complexHits = trimmed.match(new RegExp(COMPLEX.source, 'gi'))?.length ?? 0;
  score += Math.min(2, complexHits);
  if (SIMPLE.test(trimmed) && complexHits === 0) {
    score -= 1;
  }
  if (edits) {
    score += 1;
  }
  if (mode === 'plan') {
    score += 1;
  }
  if (attachments.some((a) => a.kind !== 'image')) {
    score += 1;
  }
  // Een licht model alleen voor losse kennisvragen; zodra het om de repo gaat minimaal het standaardmodel.
  const repo = edits || REPO.test(trimmed);
  const level = Math.min(3, Math.max(repo ? 2 : 0, score)) as Level;
  const label = ['triviaal', 'eenvoudig', 'gemiddeld', 'complex'][level];
  const category = categorize(trimmed, attachments, repo);
  return { level, edits, claudeOnly: false, category, reason: `${label}, ${category}${edits ? ', met wijzigingen' : ''}` };
};

const EFFORT_BY_LEVEL: Effort[] = ['low', 'low', 'medium', 'high'];
const TIER_BY_LEVEL: Tier[] = ['cheap', 'cheap', 'standard', 'strong'];

/** Vanaf dit gebruik (%) wordt een provider gemeden zolang een andere ruimte heeft. */
const BUSY = 80;
/** Vanaf dit gebruik (%) wordt een provider niet meer gekozen. */
const FULL = 95;

const clampEffort = (candidate: Candidate, wanted: Effort): Effort | null => {
  if (candidate.efforts.length === 0) {
    return null;
  }
  const order: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const allowed = candidate.efforts.filter((e) => order.indexOf(e) <= order.indexOf('high'));
  const pool = allowed.length > 0 ? allowed : candidate.efforts;
  return pool.includes(wanted) ? wanted : pool.reduce((best, e) => (Math.abs(order.indexOf(e) - order.indexOf(wanted)) < Math.abs(order.indexOf(best) - order.indexOf(wanted)) ? e : best));
};

export type RouteInput = {
  task: Task;
  mode: Mode | null;
  hasImages: boolean;
  available: Set<ProviderId>;
  limits: Record<ProviderId, Limits>;
  /** Antigravity: quotum per modelgroep; een Gemini-model telt tegen de Gemini-groep, Claude tegen die van Claude en GPT. */
  antigravityGroups?: LimitGroup[];
  /** Vorige keuze in dit gesprek: blijven we erbij als dat past, zodat de prompt-cache van Claude niet steeds verloren gaat. */
  previous?: { provider: ProviderId; model: string; effort: Effort | null };
};

export type Route = { candidate: Candidate; effort: Effort | null; reason: string };

// Voorkeur per provider als de ruimte gelijk is: Claude kent de tools, skills en CLAUDE.md van de gebruiker.
const PREFERENCE: Record<ProviderId, number> = { claude: 0, openai: 6, antigravity: 9, gemini: 12 };

export const chooseRoute = async (input: RouteInput): Promise<Route | null> => {
  const { task } = input;
  // Ontwerpwerk vraagt altijd het sterke model (Opus); de effort volgt wel de zwaarte.
  const wantedTier = task.category === 'design' ? 'strong' : TIER_BY_LEVEL[task.level];
  const wantedEffort = EFFORT_BY_LEVEL[task.level];
  const limitsOf = (c: Candidate) => {
    const family = /claude|gpt/i.test(c.model) ? 'claude' : 'gemini';
    const group = c.provider === 'antigravity' ? input.antigravityGroups?.find((g) => g.family === family) : undefined;
    return group?.limits ?? input.limits[c.provider];
  };
  const all = (await routable()).filter((c) => input.available.has(c.provider));
  const usable = all.filter((c) => {
    if (usedPercent(limitsOf(c)) >= FULL) {
      return false;
    }
    if (task.claudeOnly && c.provider !== 'claude') {
      return false;
    }
    // Codex en Gemini kunnen in deze app niet om toestemming vragen: schrijven mag alleen als de modus dat al toestaat.
    if (task.edits && c.provider !== 'claude' && !canWrite(input.mode)) {
      return false;
    }
    // De Gemini- en Antigravity-CLI krijgen hier geen afbeeldingen mee.
    return !(input.hasImages && (c.provider === 'gemini' || c.provider === 'antigravity'));
  });
  if (usable.length === 0) {
    return null;
  }
  const rank = (t: Tier) => (t === 'cheap' ? 0 : t === 'standard' ? 1 : 2);
  // Hoger is beter: benchmarkscore (0-100, relatief aan de beste) min kosten, limietdruk en een kleine voorkeur bij gelijke stand.
  const scored = usable.map((c) => {
    const used = usedPercent(limitsOf(c));
    const measured = benchmarkScore(c, task.category);
    // Zonder meting telt een model als middelmatig: hij wint alleen als niets gemeten beschikbaar is.
    const quality = measured ?? 50;
    const tierGap = rank(c.tier) - rank(wantedTier);
    // Een te licht model voor zwaar werk kost kwaliteit die de score niet ziet; een te zwaar model voor licht werk kost limiet.
    const cost = tierGap < 0 ? -tierGap * 30 : tierGap * 12;
    const busy = used >= BUSY ? 50 + (used - BUSY) : used / 20;
    const sticky = input.previous && input.previous.provider === c.provider && input.previous.model === c.model && tierGap >= 0 ? 4 : 0;
    return { c, measured, score: quality - cost - busy + sticky - PREFERENCE[c.provider] / 6 };
  });
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0].c;
  let effort = clampEffort(best, wantedEffort);
  const steps: Effort[] = ['low', 'medium', 'high'];
  // Zelfde model als de vorige beurt: de effort blijft staan zolang hij maximaal één stap afwijkt (een wissel kost de cache).
  if (input.previous && input.previous.provider === best.provider && input.previous.model === best.model && input.previous.effort && effort) {
    if (Math.abs(steps.indexOf(input.previous.effort) - steps.indexOf(effort)) <= 1 && best.efforts.includes(input.previous.effort)) {
      effort = input.previous.effort;
    }
  }
  const used = usedPercent(limitsOf(best));
  const others = scored.slice(1).some((s) => s.c.provider !== best.provider);
  const measured = scored[0].measured;
  const why = [task.reason, measured !== null ? `vals.ai ${task.category}: ${measured}/100` : 'geen benchmark', used >= BUSY ? `${PROVIDER_LABELS[best.provider]} zit op ${used}% van zijn limiet` : others && best.provider !== 'claude' ? 'ruimte bij deze provider' : ''].filter(Boolean).join('; ');
  return { candidate: best, effort, reason: why };
};

export const limitsRecord = (claude: Limits, others: ProviderLimits): Record<ProviderId, Limits> => ({
  claude,
  openai: others.openai ?? {},
  gemini: others.gemini ?? {},
  antigravity: others.antigravity ?? {},
});
