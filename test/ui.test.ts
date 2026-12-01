// @vitest-environment jsdom
/** The flow in jsdom: steps, the paper check, the wipe, and that nothing is written anywhere. */
import { webcrypto } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultApp, addrCode, defaultPaper, renderSheet } from '../src/ui/app.js';
import { en, t } from '../src/strings/en.js';
import { isListWord, normalizeWord, storageChanges, wordMatches } from '../src/lib/check.js';
import type { CryptoLike } from '../src/lib/entropy.js';

const crypto = webcrypto as unknown as CryptoLike;
let root: HTMLElement;
let setItem: ReturnType<typeof vi.spyOn>;
let cookieSet: ReturnType<typeof vi.fn>;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app')!;
  setItem = vi.spyOn(Storage.prototype, 'setItem');
  cookieSet = vi.fn();
  Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: cookieSet });
  window.print = vi.fn();
  window.scrollTo = vi.fn() as never;
});
afterEach(() => {
  setItem.mockRestore();
});

const click = (sel: string): void => {
  const b = root.querySelector<HTMLElement>(sel);
  if (!b) throw new Error('no ' + sel + ' on ' + root.querySelector('main')?.id);
  b.click();
};
const until = async (fn: () => boolean, ms = 20000): Promise<void> => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function toPaper(app: VaultApp, opts: { words?: 24; dice?: string } = {}): Promise<void> {
  app.start();
  click('#next'); // ready -> offline
  expect(root.querySelector('main')!.id).toBe('step-offline');
  click('#next'); // -> make
  if (opts.words) (root.querySelector('#words-24') as HTMLInputElement).click();
  if (opts.dice) {
    const ta = root.querySelector('#dice') as HTMLTextAreaElement;
    ta.value = opts.dice;
    ta.dispatchEvent(new Event('input'));
  }
  click('#make');
  await until(() => !!root.querySelector('#deposit'));
}

describe('the flow', () => {
  it('goes through all eight steps; the check catches a wrong word; the wipe removes every trace', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app);
    const sec = app.secret!;
    const words = [...sec.words];
    const deposit = sec.addresses[0]!.address;
    const entropyRef = sec.entropy;
    const wordsRef = sec.words;
    expect(words).toHaveLength(12);
    expect(root.querySelector('#deposit')!.textContent).toBe(sec.addresses[0]!.address);
    expect(root.textContent).not.toContain(words.join(' ')); // the words are not on the make screen
    click('#next');
    expect(root.querySelector('main')!.id).toBe('step-paper');
    click('#mode-print');
    const sheet = root.querySelector('#sheet')!;
    expect([...sheet.querySelectorAll('.words .w')].map((n) => n.textContent)).toEqual(words);
    expect(document.body.dataset.print).toBe('sheet');
    click('#print');
    expect(window.print).toHaveBeenCalledTimes(1);
    click('#next');
    // check: wrong word first
    expect(root.querySelector('main')!.id).toBe('step-check');
    const inputs = [...root.querySelectorAll<HTMLInputElement>('input.word')];
    expect(inputs).toHaveLength(4);
    const pos = app.positions;
    for (const [i, inp] of inputs.entries()) {
      expect(inp.getAttribute('autocomplete')).toBe('off');
      expect(inp.getAttribute('spellcheck')).toBe('false');
      inp.value = words[pos[i]!]!;
    }
    const wrongIdx = 2;
    const wrong = words[pos[wrongIdx]!] === 'zoo' ? 'abandon' : 'zoo';
    inputs[wrongIdx]!.value = wrong;
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(app.checked).toBe(false);
    expect(root.querySelector(`#w${pos[wrongIdx]! + 1}-err`)!.textContent).toBe(t('check.wrong', { n: pos[wrongIdx]! + 1 }));
    inputs[wrongIdx]!.value = words[pos[wrongIdx]!]!.toUpperCase() + ' ';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(app.checked).toBe(true);
    expect(root.querySelector('#check-ok')).not.toBeNull();
    click('#next');
    expect(root.querySelector('main')!.id).toBe('step-wipe');
    // before the wipe the sheet still exists in memory (it is the print source)
    click('#wipe');
    await until(() => !!root.querySelector('#wiped'));
    expect(app.secret).toBeNull();
    expect(entropyRef.every((b) => b === 0)).toBe(true);
    expect(wordsRef).toEqual([]);
    const html = document.documentElement.outerHTML;
    for (let i = 0; i + 1 < words.length; i++) expect(html).not.toContain(`${words[i]}</span></li><li><span class="n">${i + 2}</span><span class="w">${words[i + 1]}`);
    expect(document.querySelector('#sheet, #template, .words, .hand')).toBeNull();
    expect(root.querySelector('#proved')!.textContent).toContain(t('wipe.provedStorage'));
    click('#next');
    expect(root.querySelector('main')!.id).toBe('step-store');
    // The Watch link: only after the wipe, only the public deposit address, a new tab without opener or referrer.
    const link = root.querySelector('#watch-link')!;
    expect(link.getAttribute('href')).toBe(`../../watch/app/#add=${deposit}&name=Paper%20vault`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    for (const w of words) expect(link.getAttribute('href')!.toLowerCase()).not.toContain(w + '&');
    expect(decodeURIComponent(link.getAttribute('href')!).replace(deposit, '').replace('Paper vault', '')).toBe('../../watch/app/#add=&name=');
    expect(root.querySelector('#watch-reveals')!.textContent).toBe(t('store.reveals'));
    expect(root.querySelector('#store-address')!.textContent).toBe(deposit);
    expect(root.querySelectorAll('#watch-box svg.qr')).toHaveLength(1);
    expect((root.querySelector('#watch-offline') as HTMLElement).hidden).toBe(true); // jsdom is "online"
    // Copy address writes the public address and nothing else
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x: string) => void writes.push(x) } });
    click('#copy-address');
    await until(() => writes.length > 0);
    expect(writes).toEqual([deposit]);
    await until(() => root.querySelector('#copy-address')!.textContent === t('store.copied'));
    click('#next');
    expect(root.querySelector('main')!.id).toBe('step-spend');
    click('#finish');
    expect(root.querySelector('main')!.id).toBe('step-done');
    expect(app.deposit).toBeNull();
    expect(root.textContent).not.toContain(deposit);
    expect(setItem).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
    expect(location.search).toBe('');
  });

  it('hand-writing: big numbered words and a blank form without any word', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app, { words: 24 });
    const words = [...app.secret!.words];
    expect(words).toHaveLength(24);
    click('#next');
    click('#mode-hand');
    expect([...root.querySelectorAll('#hand-words .w')].map((n) => n.textContent)).toEqual(words);
    const form = document.getElementById('template')!;
    expect(form.querySelectorAll('.words li')).toHaveLength(24);
    expect([...form.querySelectorAll('.words .w')].every((n) => n.textContent === '')).toBe(true);
    expect(form.textContent).toContain(app.secret!.addresses[0]!.address);
    expect(document.body.dataset.print).toBe('template');
    click('#print-template');
    expect(window.print).toHaveBeenCalled();
    app.wipe();
    expect(document.getElementById('template')).toBeNull();
  });

  it('pagehide wipes the secrets at once; hiding the page veils the words on screen', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app);
    const e = app.secret!.entropy;
    click('#next');
    click('#mode-hand');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.body.classList.contains('veil')).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(app.secret).toBeNull();
    expect(e.every((b) => b === 0)).toBe(true);
    expect(document.body.classList.contains('veil')).toBe(false);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('dice: mixed by default, dice only refused under 99 rolls', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app, { dice: '1 2 3 4 5 6 6 6' });
    expect(app.secret!.source).toBe('system+dice');
    expect(root.querySelector('#source')!.textContent).toBe(t('make.source.system+dice', { n: 8 }));
    expect(app.rolls).toBe('');
    click('#again');
    expect(app.secret).toBeNull();
    const ta = root.querySelector('#dice') as HTMLTextAreaElement;
    ta.value = '1'.repeat(50);
    ta.dispatchEvent(new Event('input'));
    (root.querySelector('#dice-only') as HTMLInputElement).click();
    click('#make');
    await new Promise((r) => setTimeout(r, 50));
    expect(app.secret).toBeNull();
    expect(root.querySelector('#make-err')!.textContent).toBe(t('make.diceOnlyShort', { min: 99, n: 50 }));
  });

  it('back from the paper step keeps the vault; a pageshow from the cache starts over', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app);
    const addr = app.secret!.addresses[0]!.address;
    click('#next');
    click('#back');
    expect(root.querySelector('#deposit')!.textContent).toBe(addr);
    const ev = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(ev, 'persisted', { value: true });
    window.dispatchEvent(ev);
    expect(app.secret).toBeNull();
    expect(app.step).toBe(0);
    expect(root.textContent).toContain(t('app.restarted'));
  });

  it('five addresses when asked; the sheet lists them', async () => {
    const app = new VaultApp({ root, crypto });
    app.start();
    click('#next');
    click('#next');
    (root.querySelector('#addrs-5') as HTMLInputElement).click();
    click('#make');
    await until(() => !!root.querySelector('#deposit'));
    expect(app.secret!.addresses).toHaveLength(5);
    click('#next');
    click('#mode-print');
    expect(root.querySelectorAll('#sheet .more-addr li')).toHaveLength(4);
    app.wipe();
  });
});

describe('the Watch link (round AH3)', () => {
  it('never exists before the wipe; offline it says the link needs a connection and offers the copy', async () => {
    const app = new VaultApp({ root, crypto });
    await toPaper(app);
    const deposit = app.secret!.addresses[0]!.address;
    // even if the Store step were shown before the wipe, there is no link (the secrets still exist)
    app.go(6);
    expect(root.querySelector('#watch-link')).toBeNull();
    expect(root.querySelector('#watch-box')!.textContent).toContain(t('store.watch'));
    app.go(5);
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    click('#wipe');
    await until(() => !!root.querySelector('#wiped'));
    click('#next');
    expect(root.querySelector('#watch-link')!.getAttribute('href')).toContain('#add=' + deposit);
    expect((root.querySelector('#watch-offline') as HTMLElement).hidden).toBe(false);
    expect(root.querySelector('#watch-offline')!.textContent).toBe(t('store.offline'));
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    window.dispatchEvent(new Event('online'));
    expect((root.querySelector('#watch-offline') as HTMLElement).hidden).toBe(true);
    // the clipboard refuses: the address is selected for copying by hand
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
    click('#copy-address');
    await until(() => root.querySelector('#copy-address')!.textContent === t('store.copyByHand'));
    expect(window.getSelection()!.toString()).toBe(deposit);
  });
  it('from the downloaded file (file://) the link is the absolute dogejs.com address', () => {
    const fakeWin = Object.create(window) as Window & typeof globalThis;
    Object.defineProperty(fakeWin, 'location', { value: { protocol: 'file:' } });
    const app = new VaultApp({ root, crypto, win: fakeWin });
    app.deposit = 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC';
    app.wiped = true;
    const box = app.watchBox();
    expect(box.querySelector('#watch-link')!.getAttribute('href')).toBe('https://dogejs.com/watch/app/#add=DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC&name=Paper%20vault');
  });
  it('addresses are shown in groups of four, and their text has no spaces', () => {
    const c = addrCode('DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC', 'x');
    expect(c.children).toHaveLength(9);
    expect(c.textContent).toBe('DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC');
  });
});

describe('the sheet', () => {
  const addresses = [{ index: 0, path: "m/44'/3'/0'/0/0", address: 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC' }];
  const words = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ');
  it('no QR of the words unless asked', () => {
    const s = renderSheet({ words, addresses, date: '2026-12-01', version: '0.1.0', secretQr: false, paper: 'a4', id: 'x' });
    expect(s.querySelectorAll('svg.qr')).toHaveLength(1);
    const q = renderSheet({ words, addresses, date: '2026-12-01', version: '0.1.0', secretQr: true, paper: 'letter', id: 'y' });
    expect(q.querySelectorAll('svg.qr')).toHaveLength(2);
    expect(q.className).toContain('letter');
  });
  it('an example sheet says so', () => {
    const s = renderSheet({ words, addresses, date: '2026-12-01', version: '0.1.0', secretQr: false, paper: 'a4', id: 'x', example: true });
    expect(s.querySelector('.example-tag')!.textContent).toBe(t('sheet.example'));
  });
  it('paper size from the browser region', () => {
    expect(defaultPaper('en-US')).toBe('letter');
    expect(defaultPaper('en-GB')).toBe('a4');
    expect(defaultPaper('de')).toBe('a4');
    expect(defaultPaper('es-MX')).toBe('letter');
    expect(defaultPaper(undefined)).toBe('a4');
  });
});

describe('check helpers', () => {
  it('wordMatches: exact, case and spaces ignored, 4+ letter prefix of the right word only', () => {
    expect(wordMatches(' Abandon ', 'abandon')).toBe(true);
    expect(wordMatches('aban', 'abandon')).toBe(true);
    expect(wordMatches('aba', 'abandon')).toBe(false);
    expect(wordMatches('abandonx', 'abandon')).toBe(false);
    expect(wordMatches('about', 'abandon')).toBe(false);
    expect(wordMatches('', 'abandon')).toBe(false);
    expect(normalizeWord(' ZOO ')).toBe('zoo');
  });
  it('isListWord', () => {
    expect(isListWord('zoo')).toBe(true);
    expect(isListWord('aban')).toBe(true);
    expect(isListWord('zzzz')).toBe(false);
  });
  it('storageChanges names what changed', () => {
    const s = { local: [], session: [], cookies: '', indexedDb: [], caches: [], serviceWorkers: 0 };
    expect(storageChanges(s, { ...s })).toEqual([]);
    expect(storageChanges(s, { ...s, local: ['x'], caches: ['c'] })).toEqual(['localStorage', 'Cache Storage']);
  });
});

describe('strings', () => {
  const src = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? src(join(d, e.name)) : [join(d, e.name)]));
  const code = src(join(process.cwd(), 'src/ui')).map((f) => readFileSync(f, 'utf8')).join('\n');
  it('every key used in the UI exists, and every key in the table is used', () => {
    const used = new Set([...code.matchAll(/\bt\('([a-zA-Z0-9.+]+)'/g)].map((m) => m[1]!));
    for (const k of used) expect(en, k).toHaveProperty([k]);
    // keys built at run time: make.source.<source>, and the step names / list keys passed as StringKey values
    const dynamic = new Set([...code.matchAll(/'([a-z]+\.[a-zA-Z0-9.+]+)'/g)].map((m) => m[1]!));
    const unused = Object.keys(en).filter((k) => !used.has(k) && !dynamic.has(k) && !k.startsWith('make.source.'));
    expect(unused).toEqual([]);
  });
  it('no visible English text is hard-coded in the UI code (every text node comes from the table)', () => {
    // h('tag', {...}, 'Literal text') would bypass the table: only t(...) calls, variables and symbols are allowed.
    const literals = [...code.matchAll(/h\('[a-z0-9]+', \{[^}]*\}, '([^']{3,})'/g)].map((m) => m[1]);
    expect(literals).toEqual([]);
  });
});
