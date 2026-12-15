import type { Candidate } from './catalog.js';

export type Category = 'design' | 'coding' | 'knowledge' | 'documents' | 'research';

/** Vals.ai-meting per model; `keyOf` koppelt een model uit de catalogus hieraan. */
type ModelKey = string;
type Benchmark = { name: string; category: Category };

const BENCHMARKS: Benchmark[] = [
  { name: 'Vibe Code Bench v1.1', category: 'coding' },
  { name: 'Vibe Code Bench v1.1.1', category: 'coding' },
  { name: 'Code Migration v1', category: 'coding' },
  { name: 'Code Migration v1.1', category: 'coding' },
  { name: 'Terminal-Bench 4.1', category: 'coding' },
  { name: 'Terminal-Bench 2.0', category: 'coding' },
  { name: 'SWE-bench Verified', category: 'coding' },
  { name: 'SWE-bench Multimodal', category: 'coding' },
  { name: 'IOI v2', category: 'coding' },
  { name: 'MedScribe', category: 'knowledge' },
  { name: 'MedCode', category: 'knowledge' },
  { name: 'Vals Index', category: 'knowledge' },
  { name: 'Vals Science Index', category: 'knowledge' },
  { name: 'GPQA Diamond', category: 'knowledge' },
  { name: 'MMLU Pro', category: 'knowledge' },
  { name: 'EMB v1.1', category: 'documents' },
  { name: 'MortgageTax', category: 'documents' },
  { name: 'Vals Finance Index', category: 'documents' },
  { name: 'Finance Agent v2.1', category: 'research' },
  { name: 'Legal Research Bench v2', category: 'research' },
  { name: 'Tax Agent Bench', category: 'research' },
  { name: 'SRE Bench', category: 'research' },
];

/**
 * Scores (accuracy %) van de modelpagina's op vals.ai (vals.ai/models/<id>), overgenomen op 2026-12-15. Gemeten met de
 * zwaarste effort die vals.ai gebruikt (Claude max, GPT en Gemini 4 Neon/Hydrogen xhigh, overige Gemini high); de router
 * draait ze op maximaal `high`, dus in de praktijk ligt de score wat lager. Bijwerken: dezelfde pagina's lezen, getallen vervangen.
 */
const SCORES: Record<ModelKey, Record<string, number>> = {
  'claude-haiku-5-5': { 'Vibe Code Bench v1.1': 90.44, 'Vibe Code Bench v1.1.1': 76.59, 'Code Migration v1.1': 52.36, 'Terminal-Bench 4.1': 35.86, 'SWE-bench Multimodal': 43.96, 'IOI v2': 47.28, MedScribe: 89.54, MedCode: 51.54, 'Vals Index': 57.18, 'Vals Science Index': 38.98, 'EMB v1.1': 65.48, 'Vals Finance Index': 57.45, 'Finance Agent v2.1': 65.37, 'Legal Research Bench v2': 49.04, 'Tax Agent Bench': 31.92, 'SRE Bench': 5.72 },
  'claude-sonnet-5-5': { 'Vibe Code Bench v1.1': 92.39, 'Vibe Code Bench v1.1.1': 80.88, 'Code Migration v1': 69.83, 'Code Migration v1.1': 86.88, 'Terminal-Bench 4.1': 63.64, 'SWE-bench Multimodal': 58.33, 'IOI v2': 83.06, MedScribe: 91.1, MedCode: 52.92, 'Vals Index': 69.67, 'Vals Science Index': 60.07, 'EMB v1.1': 75.9, 'Vals Finance Index': 64.53, 'Finance Agent v2.1': 67.28, 'Legal Research Bench v2': 55.29, 'Tax Agent Bench': 41.96, 'SRE Bench': 30.15 },
  'claude-opus-5-5': { 'Vibe Code Bench v1.1.1': 78.49, 'Code Migration v1.1': 81.01, 'Terminal-Bench 4.1': 62.12, 'SWE-bench Multimodal': 70.21, 'IOI v2': 95.06, MedScribe: 91.43, MedCode: 49.8, 'Vals Index': 68.6, 'Vals Science Index': 59.6, 'EMB v1.1': 75.84, 'Vals Finance Index': 65.34, 'Finance Agent v2.1': 67.85, 'Legal Research Bench v2': 57.21, 'Tax Agent Bench': 44.54, 'SRE Bench': 33.59 },
  'gpt-5.4': { 'Vibe Code Bench v1.1': 67.42, 'Code Migration v1': 34.98, 'Terminal-Bench 2.0': 58.43, 'SWE-bench Verified': 78.2, MedScribe: 77.55, MedCode: 41.29, 'GPQA Diamond': 91.67, 'MMLU Pro': 87.48, MortgageTax: 68.32 },
  'gpt-5.4-mini': { 'Vibe Code Bench v1.1': 47.97, 'Code Migration v1': 12.94, 'SWE-bench Verified': 73.0, 'GPQA Diamond': 83.08, 'MMLU Pro': 84.55, MortgageTax: 63.51, 'Tax Agent Bench': 8.81 },
  'gpt-5.5': { 'Vibe Code Bench v1.1': 69.85, 'Code Migration v1': 45.16, 'SWE-bench Verified': 82.6, MedScribe: 86.87, MedCode: 49.1, 'GPQA Diamond': 93.18, 'MMLU Pro': 88.14, MortgageTax: 68.76, 'Tax Agent Bench': 21.76, 'SRE Bench': 3.82 },
  'gemini-2.5-flash': { MedScribe: 82.87, MedCode: 38.42 },
  'gemini-2.5-pro': { 'Vibe Code Bench v1.1': 0.4, 'Terminal-Bench 2.0': 30.34, 'SWE-bench Verified': 54.4, MedScribe: 73.55, MedCode: 50.59, MortgageTax: 68.92 },
  'gemini-4-neon': { 'Vibe Code Bench v1.1.1': 80.23, 'Terminal-Bench 4.1': 63.64, 'Vals Index': 69.76, 'Vals Science Index': 64.54, 'EMB v1.1': 76.46, 'Vals Finance Index': 68.31, 'Finance Agent v2.1': 68.56, 'Legal Research Bench v2': 63.46, 'Tax Agent Bench': 54.89 },
  'gemini-4-carbon': { 'Vibe Code Bench v1.1.1': 75.77, 'Terminal-Bench 4.1': 64.14, 'Vals Index': 69.27, 'EMB v1.1': 76.47, 'Vals Finance Index': 67.05, 'Finance Agent v2.1': 67.16, 'Legal Research Bench v2': 63.94, 'Tax Agent Bench': 51.78 },
  'gemini-4-hydrogen': { 'Vibe Code Bench v1.1.1': 76.16, 'Terminal-Bench 4.1': 53.53, 'Vals Index': 67.3, 'EMB v1.1': 75.8, 'Vals Finance Index': 66.14, 'Finance Agent v2.1': 65.12, 'Legal Research Bench v2': 61.06, 'Tax Agent Bench': 52.3 },
  'gemini-4-argon': { 'Vibe Code Bench v1.1.1': 75.36, 'Code Migration v1.1': 70.8, 'SWE-bench Multimodal': 56.04, 'IOI v2': 100, MedScribe: 87.43, MedCode: 58.8, 'Vals Science Index': 56.79, 'EMB v1.1': 74.83, 'Vals Finance Index': 66, 'Finance Agent v2.1': 67.66, 'Legal Research Bench v2': 62.98, 'Tax Agent Bench': 49.22, 'SRE Bench': 44.27 },
  'gemini-3.1-pro': { 'Vibe Code Bench v1.1': 32.03, 'Code Migration v1': 17.31, 'SWE-bench Verified': 78.8, 'IOI v2': 51.83, MedScribe: 76.11, MedCode: 59.06, 'Vals Science Index': 27.86, 'GPQA Diamond': 95.45, 'MMLU Pro': 90.99, MortgageTax: 69.4, 'Tax Agent Bench': 9.29, 'SRE Bench': 0 },
  'gemini-3.8-flash': { 'Vibe Code Bench v1.1.1': 58.88, 'Code Migration v1.1': 38.65, 'SWE-bench Verified': 80, 'SWE-bench Multimodal': 40.83, 'IOI v2': 56.94, MedScribe: 84.5, MedCode: 48.13, 'Vals Science Index': 35.76, 'GPQA Diamond': 94.44, 'MMLU Pro': 90.22, 'EMB v1.1': 72.87, MortgageTax: 65.34, 'Vals Finance Index': 60.46, 'Finance Agent v2.1': 65.76, 'Legal Research Bench v2': 46.15, 'Tax Agent Bench': 32.12, 'SRE Bench': 11.07 },
};

/**
 * Per categorie: elke score gedeeld door de beste score op die benchmark (0-100), gemiddeld met als gewicht het aantal gemeten
 * modellen. Zo telt een vergelijking over providers heen (Vibe Code, MedScribe) zwaarder dan een onderling Haiku/Sonnet-duel,
 * en wint een model niet alleen omdat het toevallig maar met één zwakkere concurrent gemeten is.
 */
const relative = (category: Category, key: ModelKey) => {
  let total = 0;
  let weight = 0;
  for (const benchmark of BENCHMARKS.filter((b) => b.category === category)) {
    const score = SCORES[key]?.[benchmark.name];
    const values = Object.values(SCORES)
      .map((scores) => scores[benchmark.name])
      .filter((v): v is number => v !== undefined);
    if (score === undefined || values.length < 2) {
      continue;
    }
    total += (score / Math.max(...values)) * 100 * values.length;
    weight += values.length;
  }
  return weight > 0 ? Math.round(total / weight) : null;
};

/** Welke vals.ai-meting bij een model hoort; Sonnet via Antigravity is hetzelfde model als via Claude Code. */
const keyOf = (candidate: Candidate): ModelKey | null => {
  const id = `${candidate.model} ${candidate.label}`.toLowerCase();
  const rules: [RegExp, ModelKey][] = [
    [/haiku/, 'claude-haiku-5-5'],
    [/sonnet/, 'claude-sonnet-5-5'],
    [/opus/, 'claude-opus-5-5'],
    [/gpt-5\.4-mini/, 'gpt-5.4-mini'],
    [/gpt-5\.4/, 'gpt-5.4'],
    [/gpt-5\.5/, 'gpt-5.5'],
    [/gemini-2\.5-flash/, 'gemini-2.5-flash'],
    [/gemini-2\.5-pro/, 'gemini-2.5-pro'],
    [/neon/, 'gemini-4-neon'],
    [/carbon/, 'gemini-4-carbon'],
    [/hydrogen/, 'gemini-4-hydrogen'],
    [/argon/, 'gemini-4-argon'],
    [/gemini-3\.1-pro/, 'gemini-3.1-pro'],
    [/gemini-3\.8-flash/, 'gemini-3.8-flash'],
  ];
  return rules.find(([pattern]) => pattern.test(id))?.[1] ?? null;
};

/**
 * Ontwerpen (UI, schermen, huisstijl) heeft geen bruikbare vals.ai-meting; dit is de keuze van de gebruiker: Opus 5.5 ontwerpt
 * duidelijk beter dan Sonnet. Modellen zonder waarde tellen als middelmatig.
 */
const DESIGN: Record<ModelKey, number> = { 'claude-opus-5-5': 100, 'claude-sonnet-5-5': 85 };

/** null: geen meting voor dit model in deze categorie. */
export const benchmarkScore = (candidate: Candidate, category: Category) => {
  const key = keyOf(candidate);
  if (!key) {
    return null;
  }
  return category === 'design' ? (DESIGN[key] ?? null) : relative(category, key);
};
