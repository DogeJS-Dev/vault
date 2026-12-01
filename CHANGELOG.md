# Changelog

## 0.2.0 (2026-12-01)

### Added
- Store step: "Check the balance later with Watch", a plain link that opens DogeJS Watch in a new tab
  (`rel="noopener noreferrer"`) at `/watch/app/#add=<deposit address>&name=Paper%20vault`, where Watch asks before
  adding it. It appears only after "Remove it now", carries only the public deposit address, and one line under it
  says what opening it reveals and to whom. From the downloaded file it is the full `https://dogejs.com/watch/app/...`
  address. Offline, a line says the link needs a connection later, with the "type or scan it in Watch" guidance.
- Store step: the deposit address with its QR code, and "Copy address" (the only clipboard write, public address only;
  if the browser refuses, the address is selected for copying by hand).

### Changed
- Addresses on screen are shown in groups of four characters (easier to copy by hand and compare); copying them
  gives no spaces.
- Print: the paper size and the preview (with a three-line key: top outside, words inside, notes fold over) come
  before the Print button; the words-QR option moved below it.
- Check: "Word 6 of 12"; one way back ("Back to the words") instead of two links to the same place; the on-page
  letter keys are laid out like a phone keyboard (z on the bottom row) and are taller.
- No passphrase ("25th word") option, now final: the DogeJS Wallet cannot restore with one, and a forgotten
  passphrase loses the coins.

### Security
- No change for words or keys. See SECURITY.md, "The two things that touch the outside". The build now allows exactly
  one `clipboard.writeText(` and still refuses `execCommand`, clipboard reads and every network API.
- Tests: 48 -> 51 unit tests; the browser test follows the Watch link (new tab URL, no opener or referrer, no request by
  the vault page), checks the clipboard holds only the address, and checks the link online, offline and from file://.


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
