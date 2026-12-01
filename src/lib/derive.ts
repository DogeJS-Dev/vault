/**
 * From entropy to recovery words and deposit addresses, exactly as the DogeJS Wallet restores them:
 *
 *   words    = BIP39 English mnemonic of the entropy (12 or 24 words), no passphrase
 *   seed     = BIP39 seed (PBKDF2-HMAC-SHA512, 2048 rounds, salt "mnemonic")
 *   account  = BIP32 m/44'/3'/0'      (BIP44, SLIP-0044 coin type 3 = Dogecoin main network)
 *   address i = P2PKH address of the compressed public key at m/44'/3'/0'/0/i   (version byte 0x1e, "D...")
 *
 * This is the path and address type of the DogeJS Wallet on the main network
 * (wallet/src/lib/account.ts: accountPath() = m/44'/coinType'/0', receive chain 0, P2PKH), so the words
 * restore in the wallet with "Restore from recovery phrase" -> "Real Dogecoin" and show the same addresses.
 * The DogeJS Wallet has no field for a BIP39 passphrase, so the vault never uses one.
 */

import { HDNode, entropyToMnemonic, mainnet, mnemonicToEntropy, mnemonicToSeed, validateMnemonic } from '@dogejs/core';

/** The account path the DogeJS Wallet uses on the main network. */
export const ACCOUNT_PATH = "m/44'/3'/0'";

/** Full path of receive address `i`. */
export function addressPath(i: number): string {
  return `${ACCOUNT_PATH}/0/${i}`;
}

export interface VaultAddress {
  index: number;
  path: string;
  address: string;
}

export interface VaultKeys {
  /** The recovery words, in order. Secret: the caller wipes the array (fill('')) when done. */
  words: string[];
  /** Receive addresses 0..count-1 (public). */
  addresses: VaultAddress[];
}

/** Receive addresses of a phrase (the phrase is validated: length, words and checksum). */
export async function addressesFromPhrase(phrase: string, count = 1): Promise<VaultAddress[]> {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new RangeError('count must be 1 to 20');
  if (!validateMnemonic(phrase)) throw new TypeError('Not a valid BIP39 English recovery phrase (length, words or checksum).');
  const seed = await mnemonicToSeed(phrase, '');
  const root = HDNode.fromSeed(seed, mainnet);
  seed.fill(0);
  const account = root.derive(ACCOUNT_PATH);
  root.wipe();
  const receive = account.deriveChild(0);
  account.wipe();
  const out: VaultAddress[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const child = receive.deriveChild(i);
      out.push({ index: i, path: addressPath(i), address: child.toAddress() });
      child.wipe();
    }
  } finally {
    receive.wipe();
  }
  return out;
}

/** Words and addresses from 16 or 32 bytes of entropy. The entropy is not wiped here (the caller owns it). */
export async function vaultFromEntropy(entropy: Uint8Array, count = 1): Promise<VaultKeys> {
  if (!(entropy instanceof Uint8Array) || (entropy.length !== 16 && entropy.length !== 32)) throw new TypeError('entropy must be 16 or 32 bytes');
  const phrase = entropyToMnemonic(entropy);
  const words = phrase.split(' ');
  // Round trip: the words must give back exactly these bytes (BIP39 checksum and word list).
  const back = mnemonicToEntropy(phrase);
  const same = back.length === entropy.length && back.every((b, i) => b === entropy[i]);
  back.fill(0);
  if (!same) throw new Error('Internal check failed: the words do not encode the entropy.');
  const addresses = await addressesFromPhrase(phrase, count);
  return { words, addresses };
}

/** Overwrites a words array in place and empties it. */
export function wipeWords(words: string[] | null | undefined): void {
  if (!words) return;
  words.fill('');
  words.length = 0;
}
