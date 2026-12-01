// Builds the DogeJS Vault page into the site folder, a self-contained single-file copy, and the npm library.
//
// Output (default: the site folder beside the code, override with VAULT_OUT):
//   index.html                  the hosted page (strict CSP in a meta tag, scripts and styles by SRI)
//   app-<sha256:12>.js          the page's script (IIFE, hash-pinned name, SRI sha384)
//   app-<sha256:12>.css         the page's styles (hash-pinned name, SRI sha384)
//   dogejs-vault-<version>.html everything inlined in one file for offline use (CSP with sha256 hashes)
//   THIRD_PARTY_LICENSES.txt, build-info.json, SHA256SUMS
// and dist/index.mjs (the library API, @dogejs/core external).
//
// The build is reproducible: no timestamps, sorted file lists, deterministic esbuild output. Two runs give
// byte-identical files (test/build.test.ts builds twice into temporary folders and compares).
// The build hash is the SHA-256 of the sorted "<sha256>  <path>\n" lines of every file except
// build-info.json and SHA256SUMS.
//
// It refuses to write a bundle that contains Math.random, any network API, any storage write, innerHTML-style
// sinks, or a service worker registration (see FORBIDDEN below), and one that writes the clipboard anywhere but
// in the single "Copy address" call (public deposit address only).

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(process.env.VAULT_OUT ?? join(here, '../../../dogejs/site/vault/app'));
const DIST = resolve(process.env.VAULT_DIST ?? join(here, 'dist'));
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const SINGLE = `dogejs-vault-${VERSION}.html`;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256b64 = (buf) => createHash('sha256').update(buf).digest('base64');
const sri = (buf) => `sha384-${createHash('sha384').update(buf).digest('base64')}`;

// Patterns that must never appear in the shipped script. Reading storage (to prove nothing was written) is
// allowed; writing is not. The libraries bundled (noble, scure, qrcode-generator) contain none of these.
const FORBIDDEN = [
  ['Math.random', /Math\.random/],
  ['fetch(', /\bfetch\s*\(/],
  ['XMLHttpRequest', /XMLHttpRequest/],
  ['WebSocket', /WebSocket/],
  ['EventSource', /EventSource/],
  ['sendBeacon', /sendBeacon/],
  ['storage setItem', /setItem\s*\(/],
  ['indexedDB.open', /indexedDB\.open|\.open\(\s*["'`]/],
  ['caches.open', /caches\.open/],
  ['cookie write', /\.cookie\s*=(?!=)/],
  ['innerHTML', /innerHTML|outerHTML|insertAdjacentHTML|document\.write/],
  ['service worker', /serviceWorker\.register/],
  ['history write', /pushState|replaceState|location\.hash\s*=|location\.search\s*=/],
  ['workers', /new Worker|importScripts|SharedWorker/],
  ['clipboard read or non-text write', /execCommand|clipboard\.(read|readText|write)\s*\(|ClipboardItem/],
  ['eval', /\beval\s*\(|new Function\s*\(/],
];

const CSP_COMMON = [
  "default-src 'none'",
  "connect-src 'none'",
  "img-src data:",
  "media-src 'none'",
  "font-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
];

const js = await build({
  entryPoints: [join(here, 'src/ui/main.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  write: false,
  metafile: true,
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
  logLevel: 'warning',
});
const jsBytes = Buffer.from(js.outputFiles[0].contents);
const jsText = jsBytes.toString('utf8');
for (const [name, re] of FORBIDDEN) if (re.test(jsText)) throw new Error(`the vault bundle must not contain ${name} (${re})`);
// The clipboard is written in exactly one place: "Copy address" on the Store step, after the wipe, with the public
// deposit address only (test/ui.test.ts checks what is written).
if ((jsText.match(/clipboard\.writeText\(/g) ?? []).length !== 1) throw new Error('the vault bundle must write the clipboard in exactly one place (Copy address)');
const bundledPackages = [...new Set(Object.keys(js.metafile.inputs).map((p) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(p)?.[1] ?? (/(^|\/)core\/dist\//.test(p) ? '@dogejs/core' : null)).filter(Boolean))].sort();

const css = await build({ entryPoints: [join(here, 'src/static/app.css')], bundle: true, minify: true, write: false, loader: { '.css': 'css' }, logLevel: 'warning' });
const cssBytes = Buffer.from(css.outputFiles[0].contents);
if (/url\(|@import/.test(cssBytes.toString('utf8'))) throw new Error('the stylesheet must not load anything');

const jsName = `app-${sha256(jsBytes).slice(0, 12)}.js`;
const cssName = `app-${sha256(cssBytes).slice(0, 12)}.css`;
const template = readFileSync(join(here, 'src/static/index.html'), 'utf8');

// Hosted page.
const CSP_HOSTED = [CSP_COMMON[0], "script-src 'self'", "style-src 'self'", ...CSP_COMMON.slice(1)].join('; ');
const hosted = template
  .replace('{{CSP}}', CSP_HOSTED)
  .replace('{{STYLE}}', `<link rel="stylesheet" href="${cssName}" integrity="${sri(cssBytes)}">`)
  .replace('{{SCRIPT}}', `<script src="${jsName}" integrity="${sri(jsBytes)}" defer></script>`);
if (/\{\{/.test(hosted)) throw new Error('unreplaced placeholder in index.html');

// Single file: the same script and styles inline, allowed by their SHA-256 in the CSP.
if (/<\/script/i.test(jsText)) throw new Error('the bundle contains </script and cannot be inlined');
if (/<\/style/i.test(cssBytes.toString('utf8'))) throw new Error('the stylesheet contains </style and cannot be inlined');
const inlineJs = `\n${jsText}\n`;
const inlineCss = `\n${cssBytes.toString('utf8')}\n`;
const licences = readFileSync(join(here, 'THIRD_PARTY_LICENSES'), 'utf8');
if (licences.includes('--')) {
  // "--" is allowed in HTML comments, "-->" is not.
  if (licences.includes('-->')) throw new Error('THIRD_PARTY_LICENSES contains -->');
}
const CSP_SINGLE = [CSP_COMMON[0], `script-src 'sha256-${sha256b64(Buffer.from(inlineJs))}'`, `style-src 'sha256-${sha256b64(Buffer.from(inlineCss))}'`, ...CSP_COMMON.slice(1)].join('; ');
const single = template
  .replace('{{CSP}}', CSP_SINGLE)
  .replace('{{STYLE}}', `<style>${inlineCss}</style>`)
  .replace('{{SCRIPT}}', `<script>${inlineJs}</script>`)
  .replace('</html>', `</html>\n<!--\nDogeJS Vault ${VERSION}, single-file build. Source: https://github.com/DogeJS-Dev (packages/vault). MIT licence.\n\n${licences}-->\n`);

const files = new Map([
  ['index.html', Buffer.from(hosted)],
  [jsName, jsBytes],
  [cssName, cssBytes],
  [SINGLE, Buffer.from(single)],
  ['THIRD_PARTY_LICENSES.txt', Buffer.from(licences)],
]);
const paths = [...files.keys()].sort();
const sumLines = paths.map((p) => `${sha256(files.get(p))}  ${p}\n`).join('');
const buildHash = sha256(Buffer.from(sumLines));

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (/^app-[0-9a-f]{12}\.(js|css)$|^dogejs-vault-.*\.html$/.test(f) && !files.has(f)) rmSync(join(OUT, f));
for (const [p, b] of files) writeFileSync(join(OUT, p), b);
writeFileSync(join(OUT, 'SHA256SUMS'), sumLines);
const info = {
  name: pkg.name,
  version: VERSION,
  buildHash,
  buildHashRule: 'SHA-256 of the sorted lines "<sha256>  <path>\\n" (sha256sum format) for every file listed in "files" (the same text as SHA256SUMS).',
  verify: 'cd vault/app && sha256sum -c SHA256SUMS',
  singleFile: { path: SINGLE, bytes: files.get(SINGLE).length, sha256: sha256(files.get(SINGLE)) },
  files: Object.fromEntries(paths.map((p) => [p, { bytes: files.get(p).length, sha256: sha256(files.get(p)) }])),
  subresourceIntegrity: { [jsName]: sri(jsBytes), [cssName]: sri(cssBytes) },
  contentSecurityPolicy: CSP_HOSTED,
  contentSecurityPolicySingleFile: CSP_SINGLE,
  bundledPackages,
};
writeFileSync(join(OUT, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');

// The library (npm): plain ESM, @dogejs/core external. Not part of the site.
const lib = await build({
  entryPoints: [join(here, 'src/index.ts')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'neutral',
  external: ['@dogejs/core'],
  legalComments: 'none',
  write: false,
  logLevel: 'warning',
});
mkdirSync(DIST, { recursive: true });
writeFileSync(join(DIST, 'index.mjs'), lib.outputFiles[0].contents);

if (!existsSync(join(OUT, 'index.html'))) throw new Error('build failed');
console.log(`DogeJS Vault ${VERSION} -> ${OUT}`);
console.log(`build hash ${buildHash}`);
for (const p of paths) console.log(`  ${sha256(files.get(p))}  ${String(files.get(p).length).padStart(7)} B  ${p}`);
console.log(`  SRI ${jsName}: ${sri(jsBytes)}`);
console.log(`  SRI ${cssName}: ${sri(cssBytes)}`);
console.log(`  bundled: ${bundledPackages.join(', ')}`);
