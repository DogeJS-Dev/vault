/** The paper check (step 5) and the "nothing was stored" self-check (step 6). */

import { englishWordlist } from '@dogejs/core';
import { randomInt, type CryptoLike } from './entropy.js';

/** `count` different word positions (0-based) out of `total`, chosen with crypto.getRandomValues, in ascending order. */
export function pickPositions(total: number, count: number, c?: CryptoLike): number[] {
  if (!Number.isInteger(total) || !Number.isInteger(count) || count < 1 || count > total) throw new RangeError('bad count');
  const pool = Array.from({ length: total }, (_, i) => i);
  // Partial Fisher-Yates with an unbiased generator.
  for (let i = 0; i < count; i++) {
    const j = i + randomInt(total - i, c);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}

/** Lower case, no spaces around it. */
export function normalizeWord(s: string): string {
  return String(s).normalize('NFKC').trim().toLowerCase();
}

/**
 * True when what was typed is the expected word. BIP39 English words are unique in their first four letters, so a
 * typed word also counts when it is at least four letters long and is the start of the expected word only (people
 * write the first four letters on metal backups). It must still be a start of the right word, never another word.
 */
export function wordMatches(typed: string, expected: string): boolean {
  const t = normalizeWord(typed);
  const e = normalizeWord(expected);
  if (!t || !e) return false;
  if (t === e) return true;
  return t.length >= 4 && e.startsWith(t);
}

/** True when the text is a word of the BIP39 English list (or a unique 4+ letter start of one). */
export function isListWord(typed: string): boolean {
  const t = normalizeWord(typed);
  if (!t) return false;
  if (englishWordlist.includes(t)) return true;
  return t.length >= 4 && englishWordlist.filter((w) => w.startsWith(t)).length === 1;
}

/** What the page can see of this browser's storage for this site. Names only, never values. */
export interface StorageSnapshot {
  local: string[];
  session: string[];
  cookies: string;
  indexedDb: string[] | null;
  caches: string[] | null;
  serviceWorkers: number | null;
}

/** Reads a snapshot. Every part that the browser does not offer (e.g. on file://) is null or empty. */
export async function snapshotStorage(w: Window & typeof globalThis = window): Promise<StorageSnapshot> {
  const keys = (s: Storage | undefined | null): string[] => {
    try {
      if (!s) return [];
      const out: string[] = [];
      for (let i = 0; i < s.length; i++) out.push(String(s.key(i)));
      return out.sort();
    } catch {
      return [];
    }
  };
  let local: string[] = [];
  let session: string[] = [];
  try {
    local = keys(w.localStorage);
  } catch {
    /* blocked */
  }
  try {
    session = keys(w.sessionStorage);
  } catch {
    /* blocked */
  }
  let cookies = '';
  try {
    cookies = w.document.cookie || '';
  } catch {
    /* none */
  }
  let indexedDb: string[] | null = null;
  try {
    const idb = w.indexedDB as IDBFactory & { databases?: () => Promise<{ name?: string }[]> };
    if (idb && typeof idb.databases === 'function') indexedDb = (await idb.databases()).map((d) => String(d.name)).sort();
  } catch {
    indexedDb = null;
  }
  let cacheNames: string[] | null = null;
  try {
    if (w.caches) cacheNames = (await w.caches.keys()).sort();
  } catch {
    cacheNames = null;
  }
  let serviceWorkers: number | null = null;
  try {
    if (w.navigator.serviceWorker && typeof w.navigator.serviceWorker.getRegistrations === 'function') {
      const regs = await w.navigator.serviceWorker.getRegistrations();
      serviceWorkers = regs.filter((r) => new URL(r.scope).pathname.length > 0 && w.location.pathname.startsWith(new URL(r.scope).pathname)).length;
    }
  } catch {
    serviceWorkers = null;
  }
  return { local, session, cookies, indexedDb, caches: cacheNames, serviceWorkers };
}

/** The parts that differ between two snapshots (empty: nothing was added or removed). */
export function storageChanges(before: StorageSnapshot, after: StorageSnapshot): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if (!same(before.local, after.local)) out.push('localStorage');
  if (!same(before.session, after.session)) out.push('sessionStorage');
  if (before.cookies !== after.cookies) out.push('cookies');
  if (!same(before.indexedDb, after.indexedDb)) out.push('IndexedDB');
  if (!same(before.caches, after.caches)) out.push('Cache Storage');
  if (before.serviceWorkers !== after.serviceWorkers) out.push('service workers');
  return out;
}
