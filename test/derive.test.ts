/**
 * Derivation: the vault's words and addresses against (1) the published BIP39/BIP32/libdogecoin vectors and
 * (2) an independent implementation written from the specifications (test/independent.ts).
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { englishWordlist, mnemonicToEntropy, validateMnemonic } from '@dogejs/core';
import { ACCOUNT_PATH, addressPath, addressesFromPhrase, vaultFromEntropy, wipeWords } from '../src/lib/derive.js';
import * as ind from './independent.js';

const vec = (f: string): any => JSON.parse(readFileSync(new URL(`./vectors/${f}`, import.meta.url), 'utf8'));
const trezor = vec('bip39-trezor-english.json');
const bip32 = vec('bip32-bips.json');
const libdoge = vec('libdogecoin-bip39.json');

describe('the independent implementation matches the specifications', () => {
  it('uses the official BIP39 English word list (SHA-256 of english.txt)', () => {
    expect(createHash('sha256').update(englishWordlist.join('\n') + '\n').digest('hex')).toBe('2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
    expect(englishWordlist).toHaveLength(2048);
  });

  it('BIP39 Trezor vectors: words, seed (passphrase TREZOR) and master xprv, all 24', () => {
    for (const [entropyHex, words, seedHex, xprv] of trezor.english as string[][]) {
      expect(ind.mnemonic(Buffer.from(entropyHex!, 'hex'), englishWordlist).join(' ')).toBe(words);
      const s = ind.seed(words!, 'TREZOR');
      expect(s.toString('hex')).toBe(seedHex);
      expect(ind.xprv(ind.master(s))).toBe(xprv);
    }
  });

  it('BIP32 test vector 1: every chain, private and public', () => {
    const v = bip32.valid[0];
    for (const c of v.chains) {
      const n = ind.derivePath(Buffer.from(v.seed, 'hex'), c.path);
      expect(ind.xprv(n), c.path).toBe(c.xprv);
      expect(ind.xpub(n), c.path).toBe(c.xpub);
    }
  });

  it('libdogecoin: account 0 receive address 0 of each phrase (main network, no passphrase)', () => {
    let n = 0;
    for (const b of libdoge.bip39) {
      for (const a of b.addresses) {
        if (a.testnet || a.passphrase !== '' || a.account !== 0 || a.change !== 0) continue;
        const node = ind.derivePath(ind.seed(b.mnemonic), `m/44'/3'/0'/0/${a.index}`);
        expect(ind.dogeAddress(node)).toBe(a.address);
        n++;
      }
    }
    expect(n).toBeGreaterThanOrEqual(5);
  });
});

describe('the vault derivation', () => {
  it('is the DogeJS Wallet main-network path', () => {
    expect(ACCOUNT_PATH).toBe("m/44'/3'/0'");
    expect(addressPath(4)).toBe("m/44'/3'/0'/0/4");
  });

  it('gives the published address of the well-known test phrase', async () => {
    const [a] = await addressesFromPhrase('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', 1);
    expect(a).toEqual({ index: 0, path: "m/44'/3'/0'/0/0", address: 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC' });
  });

  it('matches every libdogecoin receive-address vector', async () => {
    for (const b of libdoge.bip39) {
      const want = b.addresses.filter((a: any) => !a.testnet && a.passphrase === '' && a.account === 0 && a.change === 0);
      if (!want.length) continue;
      const max = Math.max(...want.map((a: any) => a.index)) + 1;
      const got = await addressesFromPhrase(b.mnemonic, max);
      for (const a of want) expect(got[a.index]!.address).toBe(a.address);
    }
  });

  it('agrees with the independent implementation for 12 random vaults of 12 and 24 words (5 addresses each)', async () => {
    for (let r = 0; r < 12; r++) {
      const entropy = randomBytes(r % 2 ? 32 : 16);
      const v = await vaultFromEntropy(new Uint8Array(entropy), 5);
      expect(v.words).toEqual(ind.mnemonic(entropy, englishWordlist));
      expect(v.words).toHaveLength(r % 2 ? 24 : 12);
      const s = ind.seed(v.words.join(' '));
      const account = ind.derivePath(s, "m/44'/3'/0'");
      const receive = ind.child(account, 0);
      for (let i = 0; i < 5; i++) {
        expect(v.addresses[i]).toEqual({ index: i, path: `m/44'/3'/0'/0/${i}`, address: ind.dogeAddress(ind.child(receive, i)) });
        expect(v.addresses[i]!.address).toMatch(/^D[1-9A-HJ-NP-Za-km-z]{33}$/);
      }
    }
  }, 60_000);

  it('dice-only vector published on the product page (rolls 123456 x17), checked independently', async () => {
    const rolls = '123456'.repeat(17);
    const ent = createHash('sha256').update(rolls).digest();
    for (const [n, first, addr] of [[16, 'more matter caught bind tip twin indicate visa rifle angle defense local', 'DGAQbZnBPk3W2MUGeu5dBtxYvJLPxRqpkc'], [32, 'more matter caught bind tip twin indicate visa rifle angle defense lizard', 'DENgjLpHyQuZcjjQ5Pue28PLfjDvQ5Rg3f']] as const) {
      const words = ind.mnemonic(ent.subarray(0, n), englishWordlist);
      expect(words.slice(0, 12).join(' ')).toBe(first);
      expect(ind.dogeAddress(ind.derivePath(ind.seed(words.join(' ')), "m/44'/3'/0'/0/0"))).toBe(addr);
      const v = await vaultFromEntropy(new Uint8Array(ent.subarray(0, n)), 1);
      expect(v.addresses[0]!.address).toBe(addr);
    }
  });

  it('the words are a valid BIP39 phrase whose entropy is exactly the input (checksum included)', async () => {
    const e = new Uint8Array(randomBytes(16));
    const v = await vaultFromEntropy(e, 1);
    const phrase = v.words.join(' ');
    expect(validateMnemonic(phrase)).toBe(true);
    expect(Buffer.from(mnemonicToEntropy(phrase)).equals(Buffer.from(e))).toBe(true);
    // Changing the last word to any other word breaks the checksum in most cases (only 1 in 16 survives).
    const others = englishWordlist.filter((w) => w !== v.words[11]);
    const survivors = others.filter((w) => validateMnemonic([...v.words.slice(0, 11), w].join(' '))).length;
    expect(survivors).toBe(127); // 2048 words, 4 checksum bits: 128 valid last words, minus the original
  });

  it('refuses bad input', async () => {
    await expect(vaultFromEntropy(new Uint8Array(15))).rejects.toThrow();
    await expect(vaultFromEntropy(new Uint8Array(20))).rejects.toThrow();
    await expect(addressesFromPhrase('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon', 1)).rejects.toThrow(/checksum/);
    await expect(addressesFromPhrase('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', 0)).rejects.toThrow(RangeError);
  });

  it('wipeWords overwrites and empties the array', () => {
    const w = ['a', 'b'];
    const ref = w;
    wipeWords(w);
    expect(ref).toEqual([]);
    expect(() => wipeWords(null)).not.toThrow();
  });
});
