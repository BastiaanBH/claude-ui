// Sleutels, vertrouwen en versleuteling (NaCl box). Formaat en verificatiecode liggen vast: andere apps met hetzelfde
// postvak moeten berichten kunnen lezen.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import nacl from 'tweetnacl';

export type Trust = 'verified' | 'known' | 'changed';
export type Peer = { id: string; uid: string; key: string; account: string; host: string; seen?: number; trust: Trust };
export type OpenedMessage = { text: string; from: string; fromId: string; trust: Trust; sent: number; nonce: string };
type Known = Record<string, { key: string; account: string; verified: boolean; first_seen: number; uid?: string }>;

export const MAX_TEXT = 8000;
const MAX_AGE_S = 8 * 86400;
const CLOCK_SKEW_S = 600;

let dir = '';
const file = (name: string) => path.join(dir, name);

export const setPeersDir = (folder: string) => {
  dir = folder;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
};

export const readJson = <T>(name: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file(name), 'utf8')) as T;
  } catch {
    return fallback;
  }
};

export const writeJson = (name: string, data: unknown, mode = 0o600) => {
  const tmp = `${file(name)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), { mode });
  renameSync(tmp, file(name));
};

let ownKey: nacl.BoxKeyPair | null = null;

const keyPair = () => {
  if (ownKey) {
    return ownKey;
  }
  try {
    const secret = Buffer.from(readFileSync(file('peer-key'), 'ascii').trim(), 'hex');
    if (secret.length === nacl.box.secretKeyLength) {
      ownKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(secret));
      return ownKey;
    }
  } catch {
    // nieuwe sleutel hieronder
  }
  ownKey = nacl.box.keyPair();
  const tmp = `${file('peer-key')}.tmp`;
  writeFileSync(tmp, Buffer.from(ownKey.secretKey).toString('hex'), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file('peer-key'));
  return ownKey;
};

export const publicHex = () => Buffer.from(keyPair().publicKey).toString('hex');

export const ownId = () => {
  const settings = readJson<{ id?: string }>('peer-id.json', {});
  if (settings.id && /^[0-9a-f]{16}$/.test(settings.id)) {
    return settings.id;
  }
  const id = randomBytes(8).toString('hex');
  writeJson('peer-id.json', { id });
  return id;
};

const loadKnown = (): Known => {
  const data = readJson<Known>('peers-known.json', {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
};

/** Vertrouwen bij het eerste contact; 'changed' = andere sleutel dan eerst: niets versturen of aannemen. */
export const trust = (peerId: string, keyHex: string, account = '', uid = ''): Trust => {
  const known = loadKnown();
  const entry = known[peerId];
  if (!entry) {
    known[peerId] = { key: keyHex, account, verified: false, first_seen: Date.now() / 1000, ...(uid ? { uid } : {}) };
    writeJson('peers-known.json', known);
    return 'known';
  }
  if (entry.key !== keyHex) {
    return 'changed';
  }
  let dirty = false;
  if (uid && !entry.uid) {
    entry.uid = uid;
    dirty = true;
  }
  if (account && entry.account !== account) {
    entry.account = account;
    dirty = true;
  }
  if (dirty) {
    writeJson('peers-known.json', known);
  }
  return entry.verified ? 'verified' : 'known';
};

export const setTrusted = (peerId: string, keyHex: string, account: string, verified: boolean) => {
  const known = loadKnown();
  const old = known[peerId];
  known[peerId] = { key: keyHex, account, verified, first_seen: old?.first_seen ?? Date.now() / 1000, ...(old?.uid ? { uid: old.uid } : {}) };
  writeJson('peers-known.json', known);
};

export const safetyCode = (keyHex: string) => {
  const pair = [Buffer.from(publicHex(), 'hex'), Buffer.from(keyHex, 'hex')].sort(Buffer.compare);
  const digest = createHash('sha256').update(Buffer.concat([Buffer.from('claudehive-peers-v1'), pair[0], pair[1]])).digest();
  const digits = (digest.readBigUInt64BE(0) % 10n ** 12n).toString().padStart(12, '0');
  return `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}`;
};

export const findPeers = (peers: Peer[], name: string) => {
  const needle = name.trim().toLowerCase();
  const exact = peers.filter((p) => p.id === needle || p.account.toLowerCase() === needle);
  return exact.length ? exact : peers.filter((p) => needle && p.account.toLowerCase().includes(needle));
};

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** De sleutellijst komt van anderen: alles wordt nagekeken, en een installatie hoort bij één account. */
export const readPeers = (people: unknown, own: string): Peer[] => {
  const known = loadKnown();
  const found = new Map<string, Omit<Peer, 'trust'>>();
  for (const person of Array.isArray(people) ? people : []) {
    if (!isObject(person)) {
      continue;
    }
    const uid = String(person.uid ?? '');
    const installations = isObject(person.installations) ? person.installations : {};
    for (const [peerId, item] of Object.entries(installations)) {
      if (!isObject(item)) {
        continue;
      }
      const keyHex = String(item.key ?? '');
      if (!uid || peerId === own || !/^[0-9a-f]{16}$/.test(peerId) || !/^[0-9a-f]{64}$/.test(keyHex)) {
        continue;
      }
      const entry = known[peerId];
      if (entry?.uid && entry.uid !== uid) {
        continue;
      }
      if (found.has(peerId) && entry?.key !== keyHex) {
        continue; // twee accounts met dezelfde installatie: de sleutel die we al kennen gaat voor
      }
      found.set(peerId, {
        id: peerId,
        uid,
        key: keyHex,
        account: String(person.name || entry?.account || '?').slice(0, 80),
        host: String(item.host || '?').slice(0, 60),
        seen: typeof item.seen === 'number' ? item.seen : undefined,
      });
    }
  }
  return [...found.values()]
    .map((peer) => ({ ...peer, trust: trust(peer.id, peer.key, peer.account, peer.uid) }))
    .sort((a, b) => a.account.toLowerCase().localeCompare(b.account.toLowerCase()));
};

export const seal = (peer: Peer, text: string, own: string) => {
  const plain = Buffer.from(JSON.stringify({ text, from_id: own, to: peer.id, ts: Date.now() / 1000 }));
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const box = nacl.box(new Uint8Array(plain), nonce, new Uint8Array(Buffer.from(peer.key, 'hex')), keyPair().secretKey);
  return Buffer.concat([Buffer.from(nonce), Buffer.from(box)]).toString('base64');
};

const firstTime = (nonce: string) => {
  const seen = readJson<Record<string, number>>('peers-seen.json', {});
  if (nonce in seen) {
    return false;
  }
  const now = Date.now() / 1000;
  const kept = Object.fromEntries(Object.entries(seen).filter(([, t]) => now - t < MAX_AGE_S + 86400));
  kept[nonce] = now;
  writeJson('peers-seen.json', kept);
  return true;
};

export const openMessage = (message: Record<string, unknown>, peer: Peer, own: string): OpenedMessage | null => {
  let plain: Record<string, unknown>;
  let nonce: Buffer;
  try {
    const raw = Buffer.from(String(message.box ?? ''), 'base64');
    nonce = raw.subarray(0, nacl.box.nonceLength);
    const opened = nacl.box.open(
      new Uint8Array(raw.subarray(nacl.box.nonceLength)),
      new Uint8Array(nonce),
      new Uint8Array(Buffer.from(peer.key, 'hex')),
      keyPair().secretKey,
    );
    if (!opened) {
      return null;
    }
    plain = JSON.parse(Buffer.from(opened).toString('utf8'));
  } catch {
    return null;
  }
  const text = String(plain.text ?? '').trim().slice(0, MAX_TEXT);
  const sent = Number(plain.ts);
  const age = Date.now() / 1000 - sent;
  if (plain.to !== own || plain.from_id !== peer.id || !text || !(age > -CLOCK_SKEW_S && age < MAX_AGE_S) || !firstTime(nonce.toString('hex'))) {
    return null;
  }
  return { text, from: peer.account, fromId: peer.id, trust: peer.trust, sent, nonce: nonce.toString('hex').slice(0, 16) };
};
