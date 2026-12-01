/** The entropy pipeline: system randomness only from crypto.getRandomValues, the dice mixer, dice only, refusals. */
import { createHash, webcrypto } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ENTROPY_BYTES, MIN_DICE_ONLY, NoSecureRandomError, diceBits, makeEntropy, parseDice, randomInt, requireCrypto, sha256, systemBytes, type CryptoLike } from '../src/lib/entropy.js';
import { pickPositions } from '../src/lib/check.js';

const nodeCrypto = webcrypto as unknown as CryptoLike;

/** A crypto that returns a known byte pattern and remembers every buffer it filled. */
function fakeCrypto(fill = (i: number) => (i * 7 + 3) & 0xff) {
  const filled: Uint8Array[] = [];
  const c: CryptoLike = {
    getRandomValues<T extends ArrayBufferView | null>(a: T): T {
      const u = new Uint8Array((a as ArrayBufferView).buffer, (a as ArrayBufferView).byteOffset, (a as ArrayBufferView).byteLength);
      for (let i = 0; i < u.length; i++) u[i] = fill(i);
      filled.push(u);
      return a;
    },
    subtle: nodeCrypto.subtle,
  };
  return { c, filled, spy: vi.spyOn(c, 'getRandomValues') };
}
const ascii = (s: string): Buffer => Buffer.from(s, 'ascii');
const h = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();

describe('requireCrypto', () => {
  it('refuses without getRandomValues or subtle.digest, and never falls back', () => {
    expect(() => requireCrypto(null)).toThrow(NoSecureRandomError);
    expect(() => requireCrypto({})).toThrow(NoSecureRandomError);
    expect(() => requireCrypto({ getRandomValues: () => 0 })).toThrow(NoSecureRandomError);
    expect(() => requireCrypto({ subtle: { digest: () => 0 } })).toThrow(NoSecureRandomError);
    expect(requireCrypto(nodeCrypto)).toBe(nodeCrypto);
  });

  it('systemBytes uses crypto.getRandomValues and refuses an all-zero generator', () => {
    const { c, spy } = fakeCrypto();
    const b = systemBytes(32, c);
    expect(spy).toHaveBeenCalledTimes(1);
    expect([...b]).toEqual(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff));
    const zero = fakeCrypto(() => 0);
    expect(() => systemBytes(32, zero.c)).toThrow(NoSecureRandomError);
    expect(systemBytes(70000, nodeCrypto)).toHaveLength(70000); // over the 65536-byte limit of one call
  });
});

describe('parseDice', () => {
  it('keeps 1-6 in order, skips separators, reports anything else', () => {
    expect(parseDice('1 2,3\n4-5.6;')).toEqual({ rolls: '123456', invalid: [] });
    expect(parseDice('1270a 7')).toEqual({ rolls: '12', invalid: ['7', '0', 'a'] });
    expect(parseDice('')).toEqual({ rolls: '', invalid: [] });
  });
  it('counts bits honestly', () => {
    expect(diceBits(99)).toBe(255);
    expect(diceBits(50)).toBe(129);
    expect(diceBits(0)).toBe(0);
  });
});

describe('makeEntropy', () => {
  it('system only: the first 16 or 32 of 32 bytes from getRandomValues; the system buffer is zeroed afterwards', async () => {
    for (const words of [12, 24] as const) {
      const { c, filled, spy } = fakeCrypto();
      const r = await makeEntropy({ words, crypto: c });
      expect(r.source).toBe('system');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(r.entropy).toHaveLength(ENTROPY_BYTES[words]);
      expect([...r.entropy]).toEqual(Array.from({ length: ENTROPY_BYTES[words] }, (_, i) => (i * 7 + 3) & 0xff));
      expect(filled[0]!.every((b) => b === 0)).toBe(true);
    }
  });

  it('system + dice: SHA-256(32 system bytes || rolls as ASCII), truncated', async () => {
    const rolls = '6152433';
    for (const words of [12, 24] as const) {
      const { c, filled } = fakeCrypto();
      const r = await makeEntropy({ words, rolls, crypto: c });
      const sys = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff));
      expect(r.source).toBe('system+dice');
      expect(Buffer.from(r.entropy).equals(h(Buffer.concat([sys, ascii(rolls)])).subarray(0, ENTROPY_BYTES[words]))).toBe(true);
      expect(filled[0]!.every((b) => b === 0)).toBe(true);
    }
  });

  it('dice never replace the system bytes unless "dice only" with 99+ rolls', async () => {
    const { c, spy } = fakeCrypto();
    const rolls = '3'.repeat(200);
    const mixed = await makeEntropy({ words: 24, rolls, crypto: c });
    expect(spy).toHaveBeenCalled();
    expect(Buffer.from(mixed.entropy).equals(h(ascii(rolls)))).toBe(false);
    await expect(makeEntropy({ words: 24, rolls: '1'.repeat(MIN_DICE_ONLY - 1), diceOnly: true, crypto: c })).rejects.toThrow(/at least 99/);
    await expect(makeEntropy({ words: 12, diceOnly: true, crypto: c })).rejects.toThrow(/at least 99/);
  });

  it('dice only: SHA-256(rolls as ASCII) and no system bytes at all (reproducible with sha256sum)', async () => {
    const { c, spy } = fakeCrypto();
    const rolls = '123456'.repeat(17); // 102 rolls
    const r24 = await makeEntropy({ words: 24, rolls, diceOnly: true, crypto: c });
    const r12 = await makeEntropy({ words: 12, rolls, diceOnly: true, crypto: c });
    expect(spy).not.toHaveBeenCalled();
    expect(r24.source).toBe('dice');
    expect(Buffer.from(r24.entropy).toString('hex')).toBe(h(ascii(rolls)).toString('hex'));
    expect(Buffer.from(r12.entropy).toString('hex')).toBe(h(ascii(rolls)).subarray(0, 16).toString('hex'));
  });

  it('refuses rolls that are not 1-6 and word counts other than 12/24', async () => {
    await expect(makeEntropy({ words: 12, rolls: '1237', crypto: nodeCrypto })).rejects.toThrow(TypeError);
    await expect(makeEntropy({ words: 18 as 12, crypto: nodeCrypto })).rejects.toThrow(RangeError);
  });

  it('real crypto: 200 vaults of entropy are all different and not all zero', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(Buffer.from((await makeEntropy({ words: 12, crypto: nodeCrypto })).entropy).toString('hex'));
    expect(seen.size).toBe(200);
  });

  it('sha256 is the standard SHA-256', async () => {
    expect(Buffer.from(await sha256(ascii('abc'), nodeCrypto)).toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('randomInt and pickPositions', () => {
  it('randomInt is in range and roughly uniform (chi-square, 6 bins)', () => {
    const bins = new Array(6).fill(0);
    for (let i = 0; i < 60000; i++) bins[randomInt(6, nodeCrypto)]++;
    const chi = bins.reduce((s, o) => s + (o - 10000) ** 2 / 10000, 0);
    expect(chi).toBeLessThan(25); // p < 0.0002 for 5 degrees of freedom
  });
  it('rejection sampling throws away values above the last full multiple', () => {
    let calls = 0;
    const c: CryptoLike = { getRandomValues: (a: any) => { a[0] = calls++ === 0 ? 0xffffffff : 5; return a; }, subtle: nodeCrypto.subtle };
    expect(randomInt(3, c)).toBe(2); // 0xffffffff is rejected for n = 3 (limit 0xffffffff), then 5 % 3
    expect(calls).toBe(2);
  });
  it('pickPositions: distinct, sorted, in range, from crypto', () => {
    for (let r = 0; r < 200; r++) {
      const p = pickPositions(12, 4, nodeCrypto);
      expect(new Set(p).size).toBe(4);
      expect([...p].sort((a, b) => a - b)).toEqual(p);
      expect(p.every((x) => x >= 0 && x < 12)).toBe(true);
    }
    expect(() => pickPositions(3, 4, nodeCrypto)).toThrow();
  });
});

describe('no Math.random in the source', () => {
  it('src/** never calls Math.random', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const files = walk(new URL('../src', import.meta.url).pathname);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/Math\.random/);
  });
});
