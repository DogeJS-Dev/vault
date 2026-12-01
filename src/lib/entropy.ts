/**
 * Where a vault's randomness comes from.
 *
 * - The system: `crypto.getRandomValues` (the browser's cryptographic random number generator). There is
 *   no fallback: without it, `requireCrypto` throws and the page refuses to make a vault.
 * - Optionally, dice rolls typed by the person (digits 1 to 6). They are MIXED with 32 fresh system bytes:
 *     entropy = first N bytes of SHA-256( 32 system bytes || the rolls as ASCII digits )
 *   so the result is at least as unpredictable as the system bytes alone, and at least as unpredictable as the
 *   rolls alone (an attacker would need both).
 * - "Dice only" (the person does not want to trust the device's generator): at least MIN_DICE_ONLY rolls, then
 *     entropy = first N bytes of SHA-256( the rolls as ASCII digits )
 *   which anyone can recompute elsewhere (e.g. `printf '%s' 1623...| sha256sum`, then BIP39 from those bytes).
 *   99 rolls of a fair die carry 99 * log2(6) = 255.9 bits.
 *
 * N is 16 bytes for 12 words and 32 bytes for 24 words (BIP39: 128 or 256 bits).
 * Every intermediate buffer is overwritten with zeros before the function returns.
 */

export type WordCount = 12 | 24;

/** Entropy bytes per word count (BIP39). */
export const ENTROPY_BYTES: Readonly<Record<WordCount, number>> = Object.freeze({ 12: 16, 24: 32 });

/** Fewest dice rolls accepted for "dice only". */
export const MIN_DICE_ONLY = 99;

/** System bytes always drawn and mixed in (also when only 12 words are made). */
export const SYSTEM_BYTES = 32;

/** The parts of `crypto` the vault needs. */
export interface CryptoLike {
  getRandomValues<T extends ArrayBufferView | null>(array: T): T;
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
}

export class NoSecureRandomError extends Error {
  constructor() {
    super('This browser has no secure random number generator (crypto.getRandomValues and crypto.subtle). The vault will not run here.');
    this.name = 'NoSecureRandomError';
  }
}

/** The browser's crypto object, or throws NoSecureRandomError. Never falls back to anything else. */
export function requireCrypto(c: unknown = (globalThis as { crypto?: unknown }).crypto): CryptoLike {
  const x = c as Partial<CryptoLike> | undefined;
  if (!x || typeof x.getRandomValues !== 'function' || !x.subtle || typeof x.subtle.digest !== 'function') throw new NoSecureRandomError();
  return x as CryptoLike;
}

/** `n` bytes from crypto.getRandomValues (in chunks of at most 65536 bytes, the API's limit). */
export function systemBytes(n: number, c: CryptoLike = requireCrypto()): Uint8Array {
  if (!Number.isInteger(n) || n <= 0) throw new RangeError('n must be a positive integer');
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) c.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  // A generator that returns all zeros is broken (2^-256 chance for 32 honest bytes): refuse.
  if (n >= 16 && out.every((b) => b === 0)) throw new NoSecureRandomError();
  return out;
}

/** Result of reading typed dice rolls. */
export interface DiceRead {
  /** The rolls as a string of digits 1-6, in the order typed. */
  rolls: string;
  /** Characters that are not 1-6 and not a separator (space, comma, line break). Non-empty means the input is refused. */
  invalid: string[];
}

/** Reads dice rolls: digits 1 to 6; spaces, commas, dots, dashes and line breaks are separators; anything else is invalid. */
export function parseDice(text: string): DiceRead {
  let rolls = '';
  const invalid: string[] = [];
  for (const ch of String(text)) {
    if (ch >= '1' && ch <= '6') rolls += ch;
    else if (/[\s,.;\-]/.test(ch)) continue;
    else if (!invalid.includes(ch)) invalid.push(ch);
  }
  return { rolls, invalid };
}

/** SHA-256 with the browser's (or Node's) Web Crypto. */
export async function sha256(data: Uint8Array, c: CryptoLike = requireCrypto()): Promise<Uint8Array> {
  return new Uint8Array(await c.subtle.digest('SHA-256', data));
}

export interface EntropyOptions {
  words: WordCount;
  /** Dice rolls as returned by parseDice().rolls (digits 1-6 only). Empty: system randomness only. */
  rolls?: string;
  /** Use the rolls alone (needs at least MIN_DICE_ONLY rolls). */
  diceOnly?: boolean;
  crypto?: CryptoLike;
}

/** How the entropy was made (shown on screen and in tests; holds no secret). */
export type EntropySource = 'system' | 'system+dice' | 'dice';

function asciiRolls(rolls: string): Uint8Array {
  if (!/^[1-6]*$/.test(rolls)) throw new TypeError('rolls must contain only the digits 1 to 6');
  return new TextEncoder().encode(rolls);
}

/**
 * Makes the entropy for a new phrase (16 or 32 bytes). The caller owns the returned bytes and must wipe them.
 * Refuses (throws) without crypto.getRandomValues, with invalid rolls, and for dice only with fewer than 99 rolls.
 */
export async function makeEntropy(opts: EntropyOptions): Promise<{ entropy: Uint8Array; source: EntropySource }> {
  const c = opts.crypto ?? requireCrypto();
  const n = ENTROPY_BYTES[opts.words];
  if (!n) throw new RangeError('words must be 12 or 24');
  const rolls = opts.rolls ?? '';
  const dice = asciiRolls(rolls);
  try {
    if (opts.diceOnly) {
      if (rolls.length < MIN_DICE_ONLY) throw new RangeError(`Dice only needs at least ${MIN_DICE_ONLY} rolls (${rolls.length} given).`);
      const h = await sha256(dice, c);
      const entropy = h.slice(0, n);
      h.fill(0);
      return { entropy, source: 'dice' };
    }
    const sys = systemBytes(SYSTEM_BYTES, c);
    try {
      if (!rolls.length) return { entropy: sys.slice(0, n), source: 'system' };
      const joined = new Uint8Array(sys.length + dice.length);
      joined.set(sys, 0);
      joined.set(dice, sys.length);
      const h = await sha256(joined, c);
      joined.fill(0);
      const entropy = h.slice(0, n);
      h.fill(0);
      return { entropy, source: 'system+dice' };
    } finally {
      sys.fill(0);
    }
  } finally {
    dice.fill(0);
  }
}

/** Bits of entropy carried by `count` fair dice rolls (for the counter on screen). */
export function diceBits(count: number): number {
  return Math.floor(count * Math.log2(6));
}

/** A uniform random integer in [0, n) from crypto.getRandomValues (rejection sampling, no modulo bias). */
export function randomInt(n: number, c: CryptoLike = requireCrypto()): number {
  if (!Number.isInteger(n) || n <= 0 || n > 0x100000000) throw new RangeError('n out of range');
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    c.getRandomValues(buf);
    const v = buf[0]!;
    if (v < limit) return v % n;
  }
}
