import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import type { ProviderId, ProviderStatus } from '../../shared/protocol.js';
import { PROVIDER_LABELS } from './catalog.js';
import { saveProviders, savedProviders } from '../projects.js';

const COOLDOWN_MS = 60 * 60 * 1000;
const BINARIES: Record<Exclude<ProviderId, 'claude'>, string> = { openai: 'codex', gemini: 'gemini', antigravity: 'agy' };
const LOGIN_HINT: Record<Exclude<ProviderId, 'claude'>, string> = { openai: '`codex login`', gemini: '`gemini` (interactief)', antigravity: '`agy login`' };

// Tijdelijk uitgesloten na een inlog- of limietfout, zodat de router er een uur niet opnieuw op botst.
const blocked = new Map<ProviderId, { reason: string; until: number }>();

export const blockProvider = (id: ProviderId, reason: string) => blocked.set(id, { reason, until: Date.now() + COOLDOWN_MS });
export const unblockProvider = (id: ProviderId) => blocked.delete(id);

const onPath = async (binary: string) => {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir && (await access(path.join(dir, binary), constants.X_OK).then(() => true, () => false))) {
      return true;
    }
  }
  return false;
};

const enabledOf = (id: ProviderId) => savedProviders()[id] ?? id === 'claude';

export const setProviderEnabled = (id: ProviderId, enabled: boolean) => saveProviders({ ...savedProviders(), [id]: enabled });

/** Kiest de gebruiker zelf een model van een provider, dan wil hij hem ook gebruiken: zet hem aan. */
export const enableProvider = async (id: ProviderId) => {
  if (!enabledOf(id)) {
    await setProviderEnabled(id, true);
  }
};

/**
 * Geen CLI-aanroepen: een CLI die niet ingelogd is, start zelf een inlogflow (Gemini opent de browser).
 * Standaard doet alleen Claude mee; Codex en Gemini pas nadat de gebruiker ze aanzet of een model ervan kiest.
 */
export const providerStatuses = async (): Promise<ProviderStatus[]> => {
  const result: ProviderStatus[] = [];
  for (const id of ['claude', 'openai', 'gemini', 'antigravity'] as const) {
    const label = PROVIDER_LABELS[id];
    const binary = id === 'claude' ? null : BINARIES[id];
    const installed = binary === null || (await onPath(binary));
    const enabled = enabledOf(id);
    const block = blocked.get(id);
    if (block && block.until < Date.now()) {
      blocked.delete(id);
    }
    const reason = !installed
      ? `\`${binary}\` niet gevonden`
      : !enabled
        ? id === 'claude'
          ? 'uitgezet'
          : `uitgezet; log eerst in met ${LOGIN_HINT[id as Exclude<ProviderId, 'claude'>]}`
        : blocked.get(id)?.reason;
    result.push({ id, label, installed, enabled, available: installed && enabled && !blocked.has(id), reason });
  }
  return result;
};

export const availableProviders = async () => new Set((await providerStatuses()).filter((s) => s.available).map((s) => s.id));
