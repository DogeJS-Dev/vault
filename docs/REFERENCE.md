# @dogejs/vault: DogeJS Vault

> The full reference. The short overview, screenshots and status are in the [README](../README.md).

A paper cold-storage maker for Dogecoin. One static page guides a person, one step per screen, through making a
new wallet whose keys exist only on paper: go offline, make it, print it (or write it by hand), check the paper,
remove the digital copy, store it, and later spend it with the DogeJS Wallet. The page sends nothing and stores
nothing. DogeJS runs no server.

- Site: `https://dogejs.com/vault/` (product page), `https://dogejs.com/vault/app/` (the tool)
- Offline: `https://dogejs.com/vault/app/dogejs-vault-0.2.0.html`, one self-contained file (SHA-256 in
  `SHA256SUMS` and on the product page)

## Compatible with the DogeJS Wallet

BIP39 English words (12, or 24 under Advanced), no passphrase, account `m/44'/3'/0'`, receive addresses
`m/44'/3'/0'/0/i`, P2PKH ("D…"). That is the wallet's main-network account. Restore with "Restore from recovery
phrase", then "Real Dogecoin". There is no passphrase ("25th word") option: the wallet cannot enter one, and a
forgotten passphrase would lose the coins.

## Build

```sh
node build.mjs                  # -> ../../../dogejs/site/vault/app (VAULT_OUT to change), dist/index.mjs
cd ../../../dogejs/site/vault/app && sha256sum -c SHA256SUMS
```

Output: `index.html`, `app-<sha256:12>.js`, `app-<sha256:12>.css`, `dogejs-vault-<version>.html`,
`THIRD_PARTY_LICENSES.txt`, `build-info.json`, `SHA256SUMS`. Reproducible: no timestamps; two builds are
byte-identical (tested). No `.mjs` on the site.

## Test

```sh
npx vitest run                  # unit + jsdom + build (51 tests)
npx tsc --noEmit -p . && npx tsc --noEmit -p tsconfig.test.json
python3 e2e/run.py              # Chrome via Playwright, port VAULT_E2E_PORT (default 9321)
```

The e2e test covers the full flow online, with the network off, and from the single file on `file://`; zero
requests after load; empty storage and a clean browser profile on disk afterwards; the printed sheet and blank form
at A4 and Letter (one page; each word in the PDF text exactly as often as in the phrase); restoring 12- and 24-word
vaults in the built DogeJS Wallet (same receive address, watch-only xpub gives the same first 5 addresses); touch
input; 320/390/820/1360, dark mode, axe-core.

## API

```js
import { makeEntropy, vaultFromEntropy, addressesFromPhrase, parseDice } from '@dogejs/vault';
const { entropy } = await makeEntropy({ words: 12, rolls: parseDice('3 1 4 1 5').rolls });
const { words, addresses } = await vaultFromEntropy(entropy, 5);
entropy.fill(0);
```

| Export | |
|---|---|
| `makeEntropy({ words: 12 \| 24, rolls?, diceOnly?, crypto? })` | `crypto.getRandomValues` (32 bytes), optionally SHA-256 mixed with dice rolls; dice only needs 99+ rolls |
| `vaultFromEntropy(entropy, count)` | words and receive addresses 0..count-1 (each derived twice and compared in the page) |
| `addressesFromPhrase(phrase, count)` | validates and derives |
| `parseDice`, `diceBits`, `randomInt`, `systemBytes`, `sha256`, `requireCrypto` | entropy helpers |
| `pickPositions`, `wordMatches`, `isListWord`, `normalizeWord` | paper check |
| `snapshotStorage`, `storageChanges` | the "saved nothing" check |

## After the vault is made

Once "Remove it now" has run, the Store step shows the deposit address, its QR code, "Copy address" and a link
"Check the balance later with Watch" (`/watch/app/#add=<address>&name=Paper%20vault`, new tab, no opener or
referrer). The link carries only the public address; the vault page itself still makes no request.

## Strings

All visible text is in `src/strings/en.ts` (one table; a test checks every key is used and no text is hard-coded).

## Security

See [SECURITY.md](../SECURITY.md): the page policy, how secrets are wiped and the limits of that, what a paper vault
does not protect against.

MIT licence. Third-party licences: `THIRD_PARTY_LICENSES`.
