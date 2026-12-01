/**
 * @dogejs/vault: the logic of the DogeJS Vault page (paper cold storage), without the DOM.
 * The page itself is built by build.mjs into the site (vault/app/) and as one self-contained HTML file.
 */
export const VERSION = '0.1.0';
export { ACCOUNT_PATH, addressPath, addressesFromPhrase, vaultFromEntropy, wipeWords, type VaultAddress, type VaultKeys } from './lib/derive.js';
export { ENTROPY_BYTES, MIN_DICE_ONLY, SYSTEM_BYTES, NoSecureRandomError, diceBits, makeEntropy, parseDice, randomInt, requireCrypto, sha256, systemBytes, type CryptoLike, type DiceRead, type EntropyOptions, type EntropySource, type WordCount } from './lib/entropy.js';
export { isListWord, normalizeWord, pickPositions, snapshotStorage, storageChanges, wordMatches, type StorageSnapshot } from './lib/check.js';
