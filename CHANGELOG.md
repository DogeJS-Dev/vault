# Changelog

## 0.1.0 (2026-12-01)

First version of the DogeJS Vault: a paper cold-storage maker.

- Eight guided steps, one per screen: Get ready, Go offline (live online/offline status and a good/better/best
  ladder), Make your vault, Put it on paper (print or write by hand), Check your paper, Remove the digital copy,
  Store it, To spend later.
- Words and addresses exactly as the DogeJS Wallet restores them on the main network: BIP39 English, 12 words
  (24 under Advanced), no passphrase, `m/44'/3'/0'/0/i`, P2PKH. One deposit address, or the first 5.
- Randomness from `crypto.getRandomValues` only; optional dice rolls mixed in with SHA-256; "dice only" with at
  least 99 rolls. Refuses to run without a secure random number generator. No `Math.random` (the build refuses it).
- Printed sheet for A4 or US Letter in three equal parts that fold like a letter (address and QR, words, notes);
  QR of the words only behind Advanced; blank hand-writing form without any word.
- Paper check: four random words typed back (on-page letter keys on touch screens); optional camera check of the
  printed QR where the browser has BarcodeDetector.
- Nothing leaves, nothing stays: CSP `default-src 'none'`, `connect-src 'none'`, Trusted Types, SRI and
  hash-pinned names; no storage, cookies, service worker, clipboard or URL writes; secrets wiped on "Remove it
  now", "Finish" and page hide; words hidden on screen while the page is hidden; refuses to run in a frame.
- One self-contained HTML file for offline use (`dogejs-vault-0.1.0.html`), CSP by SHA-256, listed in SHA256SUMS.
- Reproducible build (two builds byte-identical), `build-info.json`, `SHA256SUMS`.
- Library API (`dist/index.mjs`): `makeEntropy`, `vaultFromEntropy`, `addressesFromPhrase`, `parseDice`,
  `pickPositions`, `wordMatches`, `snapshotStorage`, `storageChanges` and helpers.
