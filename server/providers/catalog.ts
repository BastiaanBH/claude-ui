import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Effort, ModelOption, ProviderId } from '../../shared/protocol.js';
import { availableModels, savedAntigravityModels } from '../projects.js';

/**
 * cheap/standard/strong: de router kiest het niveau naar de zwaarte van de taak (strong alleen voor complex werk: Opus en het
 * nieuwste OpenAI-model). premium = nooit automatisch: Fable en Mythos, modellen die extreem veel tokens verbruiken
 * (orchestrators, deep think, 1M-context) en denkmodellen waarvan de effort niet op `high` te begrenzen is.
 */
export type Tier = 'cheap' | 'standard' | 'strong' | 'premium';

export type Candidate = {
  provider: ProviderId;
  /** Model-id zoals de provider/CLI hem verwacht. */
  model: string;
  /** Waarde in de modelkeuze van de UI. */
  value: string;
  label: string;
  tier: Tier;
  efforts: Effort[];
};

export const PROVIDER_LABELS: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI (Codex)', gemini: 'Gemini', antigravity: 'Antigravity' };

const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export const providerOf = (value: string): ProviderId =>
  value.startsWith('openai:') ? 'openai' : value.startsWith('gemini:') ? 'gemini' : value.startsWith('antigravity:') ? 'antigravity' : 'claude';

export const modelOf = (value: string) => value.replace(/^(openai|gemini|antigravity):/, '');

const claudeTier = (option: ModelOption): Tier => {
  const text = `${option.value} ${option.label}`.toLowerCase();
  if (/fable|mythos|\[1m\]/.test(text)) {
    return 'premium';
  }
  if (/opus/.test(text)) {
    return 'strong';
  }
  if (/haiku/.test(text)) {
    return 'cheap';
  }
  // "default" is afhankelijk van het abonnement en kan een duur model zijn: nooit automatisch.
  return /sonnet/.test(text) ? 'standard' : 'premium';
};

const claudeCandidates = async (): Promise<Candidate[]> => {
  const options = await availableModels();
  const candidates = options
    .map((o) => ({ option: o, tier: claudeTier(o) }))
    .filter((c) => c.tier !== 'premium')
    .map(({ option, tier }): Candidate => ({ provider: 'claude', model: option.value, value: option.value, label: option.label, tier, efforts: option.efforts }));
  if (candidates.length > 0) {
    return candidates;
  }
  return [
    { provider: 'claude', model: 'haiku', value: 'haiku', label: 'Haiku', tier: 'cheap', efforts: [] },
    { provider: 'claude', model: 'sonnet', value: 'sonnet', label: 'Sonnet', tier: 'standard', efforts: ['low', 'medium', 'high'] },
  ];
};

type CodexModel = { slug: string; display_name?: string; visibility?: string; supported_reasoning_levels?: { effort: string }[] };

/** De modellenlijst die Codex zelf bijhoudt (geen CLI-aanroep nodig). */
const codexCandidates = async (): Promise<Candidate[]> => {
  const file = path.join(process.env.CODEX_HOME ?? path.join(homedir(), '.codex'), 'models_cache.json');
  const cached = await readFile(file, 'utf8')
    .then((text) => (JSON.parse(text) as { models?: CodexModel[] }).models ?? [])
    .catch(() => [] as CodexModel[]);
  const listed = cached.filter((m) => m.visibility === 'list');
  const models = listed.length > 0 ? listed : [{ slug: 'gpt-5.4-mini' }, { slug: 'gpt-5.4' }];
  const version = (slug: string) => Number(slug.match(/(\d+(?:\.\d+)?)/)?.[1] ?? 0);
  const full = models.filter((m) => !/mini|nano/.test(m.slug));
  // Van de volledige modellen is het nieuwste het sterke (en duurdere) model, maar niet als het er maar één is.
  const newest = full.length > 1 ? Math.max(...full.map((m) => version(m.slug))) : Infinity;
  return models.map((m): Candidate => {
    const efforts = ((m as CodexModel).supported_reasoning_levels ?? [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }])
      .map((l) => l.effort as Effort)
      .filter((e) => EFFORT_ORDER.includes(e));
    return {
      provider: 'openai',
      model: m.slug,
      value: `openai:${m.slug}`,
      label: (m as CodexModel).display_name ?? m.slug,
      tier: /mini|nano/.test(m.slug) ? 'cheap' : version(m.slug) >= newest ? 'strong' : 'standard',
      efforts,
    };
  });
};

// De Gemini CLI heeft geen effort-instelling, dus het denkwerk van Pro is niet op `high` te begrenzen: Pro telt als premium.
const geminiCandidates = (): Candidate[] => [
  { provider: 'gemini', model: 'gemini-2.5-flash', value: 'gemini:gemini-2.5-flash', label: 'Gemini 2.5 Flash', tier: 'cheap', efforts: [] },
  { provider: 'gemini', model: 'gemini-2.5-pro', value: 'gemini:gemini-2.5-pro', label: 'Gemini 2.5 Pro', tier: 'premium', efforts: [] },
];

/**
 * Antigravity geeft toegang tot Claude- en Gemini-modellen. Opus is het sterke model; orchestrators (meerdere agents tegelijk) en deep think verbruiken extreem veel tokens en Fable/Mythos is te duur.
 * Onbekende namen worden nooit automatisch gekozen.
 */
const antigravityTier = (slug: string, label: string): Tier => {
  const text = `${slug} ${label}`.toLowerCase();
  if (/fable|mythos|orchestrator|ultra|deep.?think/.test(text)) {
    return 'premium';
  }
  // Woordgrenzen: "gemini" bevat "mini".
  if (/\b(flash|haiku|mini|lite|nano)\b/.test(text)) {
    return 'cheap';
  }
  // Opus altijd via Claude Code zelf (Anthropic), nooit via Antigravity.
  if (/opus/.test(text)) {
    return 'premium';
  }
  // Gemini 4 kost per vals.ai-test minder dan Sonnet 5.5 ($7-11 tegen $16): standaardniveau.
  return /sonnet|gemini-[34]|neon|argon|carbon|hydrogen|\bpro\b/.test(text) ? 'standard' : 'premium';
};

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;

/** `agy models` meldt effort als aparte modellen (claude-sonnet-5-5-low, -medium, …): groepeer ze tot één model met effort-niveaus. */
const antigravityCandidates = (): Candidate[] => {
  const groups = new Map<string, { label: string; efforts: Effort[] }>();
  for (const { slug, label } of savedAntigravityModels()) {
    const suffix = slug.match(EFFORT_SUFFIX)?.[1] as Effort | undefined;
    const base = slug.replace(EFFORT_SUFFIX, '');
    const group = groups.get(base) ?? { label: label.replace(/\s*\((low|medium|high|xhigh)\)\s*$/i, ''), efforts: [] };
    if (suffix) {
      group.efforts.push(suffix);
    }
    groups.set(base, group);
  }
  return [...groups].map(([base, { label, efforts }]) => ({
    provider: 'antigravity',
    model: base,
    value: `antigravity:${base}`,
    label,
    tier: antigravityTier(base, label),
    efforts: EFFORT_ORDER.filter((e) => efforts.includes(e)),
  }));
};

export const allCandidates = async (): Promise<Candidate[]> => [...(await claudeCandidates()), ...(await codexCandidates()), ...geminiCandidates(), ...antigravityCandidates()];

/** Alles wat de router mag kiezen: nooit premium. */
export const routable = async () => (await allCandidates()).filter((c) => c.tier !== 'premium');

/** Keuzelijst voor de UI: Claude zoals Claude Code hem aanbiedt, plus de niet-dure modellen van de andere providers. */
export const pickerModels = async (): Promise<ModelOption[]> => {
  const others = (await allCandidates()).filter((c) => c.provider !== 'claude' && c.tier !== 'premium');
  return others.map((c) => ({ value: c.value, label: c.label, efforts: c.efforts, provider: c.provider }));
};
