/** The build: reproducible, hash-pinned, SRI, strict CSP, nothing that could send or store, licences complete. */
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkgDir = process.cwd();
const version = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version as string;
function run(): string {
  const out = mkdtempSync(join(tmpdir(), 'vault-build-'));
  execFileSync(process.execPath, ['build.mjs'], { cwd: pkgDir, env: { ...process.env, VAULT_OUT: out, VAULT_DIST: join(out, '_dist') }, stdio: 'pipe' });
  return out;
}
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const files = (d: string): string[] => readdirSync(d).filter((f) => f !== '_dist').sort();

describe('build', () => {
  const a = run();
  const b = run();

  it('two builds are byte-identical (and so is the library)', () => {
    expect(files(a)).toEqual(files(b));
    for (const f of [...files(a)]) expect(sha(readFileSync(join(a, f))), f).toBe(sha(readFileSync(join(b, f))));
    expect(sha(readFileSync(join(a, '_dist/index.mjs')))).toBe(sha(readFileSync(join(b, '_dist/index.mjs'))));
  });

  it('writes exactly the expected files, never a .mjs, with hash-pinned names', () => {
    const f = files(a);
    expect(f.filter((x) => x.endsWith('.mjs'))).toEqual([]);
    expect(f.filter((x) => /^app-[0-9a-f]{12}\.js$/.test(x))).toHaveLength(1);
    expect(f.filter((x) => /^app-[0-9a-f]{12}\.css$/.test(x))).toHaveLength(1);
    expect(f).toContain(`dogejs-vault-${version}.html`);
    for (const x of f.filter((y) => /^app-/.test(y))) expect(x.slice(4, 16)).toBe(sha(readFileSync(join(a, x))).slice(0, 12));
    expect(f.sort()).toEqual([...f.filter((x) => /^app-/.test(x)), 'SHA256SUMS', 'THIRD_PARTY_LICENSES.txt', 'build-info.json', `dogejs-vault-${version}.html`, 'index.html'].sort());
  });

  it('SHA256SUMS lists every file with its real hash; the build hash is the hash of that text', () => {
    const sums = readFileSync(join(a, 'SHA256SUMS'), 'utf8');
    const lines = sums.trim().split('\n');
    expect(lines.length).toBe(5);
    for (const l of lines) {
      const [h, p] = l.split('  ');
      expect(sha(readFileSync(join(a, p!)))).toBe(h);
    }
    const info = JSON.parse(readFileSync(join(a, 'build-info.json'), 'utf8'));
    expect(info.buildHash).toBe(sha(Buffer.from(sums)));
    expect(info.singleFile.sha256).toBe(sha(readFileSync(join(a, `dogejs-vault-${version}.html`))));
  });

  it('the hosted page: strict CSP, SRI on its script and stylesheet, nothing external', () => {
    const html = readFileSync(join(a, 'index.html'), 'utf8');
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!;
    for (const d of ["default-src 'none'", "connect-src 'none'", "script-src 'self'", "style-src 'self'", "form-action 'none'", "base-uri 'none'", "object-src 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"]) expect(csp).toContain(d);
    expect(csp).not.toMatch(/https?:|unsafe|\*/);
    const js = files(a).find((x) => x.endsWith('.js'))!;
    const css = files(a).find((x) => x.endsWith('.css'))!;
    const sri = (f: string): string => 'sha384-' + createHash('sha384').update(readFileSync(join(a, f))).digest('base64');
    expect(html).toContain(`<script src="${js}" integrity="${sri(js)}" defer></script>`);
    expect(html).toContain(`<link rel="stylesheet" href="${css}" integrity="${sri(css)}">`);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(html).not.toMatch(/<script>|<style>|\sstyle="|\son[a-z]+="/); // nothing inline
  });

  it('the single file: everything inline, allowed only by its SHA-256 in the CSP, nothing external', () => {
    const html = readFileSync(join(a, `dogejs-vault-${version}.html`), 'utf8');
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!;
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    const b64 = (s: string): string => createHash('sha256').update(s).digest('base64');
    expect(csp).toContain(`script-src 'sha256-${b64(script)}'`);
    expect(csp).toContain(`style-src 'sha256-${b64(style)}'`);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/https?:|unsafe|'self'/);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).not.toMatch(/<script src|<link rel="stylesheet"|(src|href)="(https?:)?\/\//);
    expect(html).toContain('--- qrcode-generator ---'); // licences travel with the file
  });

  it('no Math.random, network, storage-write or HTML-injection code in the shipped script', () => {
    const js = readFileSync(join(a, files(a).find((x) => x.endsWith('.js'))!), 'utf8');
    for (const re of [/Math\.random/, /\bfetch\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /setItem\(/, /innerHTML/, /serviceWorker\.register/, /pushState|replaceState/, /indexedDB\.open/, /caches\.open/]) expect(js).not.toMatch(re);
    expect(js).toContain('getRandomValues');
    // the clipboard: written in exactly one place ("Copy address", the public deposit address), never read
    expect(js.match(/clipboard\.writeText\(/g)).toHaveLength(1);
    expect(js).not.toMatch(/execCommand|clipboard\.(read|readText|write)\(|ClipboardItem/);
    // the only way out is a link the visitor opens (Watch, in a new tab, without opener or referrer)
    expect(js).toContain('noopener noreferrer');
    expect(js).not.toMatch(/window\.open\(|\.open\(\s*["'`]http/);
  });

  it('THIRD_PARTY_LICENSES carries @dogejs/core’s own list unchanged', () => {
    const mine = readFileSync(join(pkgDir, 'THIRD_PARTY_LICENSES'), 'utf8');
    // the installed dependency: the sibling folder in the workspace, node_modules in a checkout of this repository alone
    const coreDir = [join(pkgDir, 'node_modules/@dogejs/core'), join(pkgDir, '../../node_modules/@dogejs/core'), join(pkgDir, '../core')].find((d) => existsSync(join(d, 'THIRD_PARTY_LICENSES')))!;
    const core = readFileSync(join(coreDir, 'THIRD_PARTY_LICENSES'), 'utf8');
    expect(mine).toContain(core);
  });
});
