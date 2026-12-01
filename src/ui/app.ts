/**
 * The guided flow: eight steps, one per screen. Secrets (entropy, words) live only in `this.secret` and in
 * the DOM nodes that show them; wipe() overwrites both. Nothing is written to any storage, the URL or the
 * clipboard (only the public address can be copied). See SECURITY.md.
 */
import { addressesFromPhrase, vaultFromEntropy, wipeWords, type VaultAddress } from '../lib/derive.js';
import { MIN_DICE_ONLY, diceBits, makeEntropy, parseDice, requireCrypto, type CryptoLike, type EntropySource, type WordCount } from '../lib/entropy.js';
import { isListWord, pickPositions, snapshotStorage, storageChanges, wordMatches, type StorageSnapshot } from '../lib/check.js';
import { t, type StringKey } from '../strings/en.js';
import { ICONS, h, icon, qrSvg, scrub, type Child } from './dom.js';

declare const __APP_VERSION__: string;
const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

const STEPS: StringKey[] = ['steps.ready', 'steps.offline', 'steps.make', 'steps.paper', 'steps.check', 'steps.wipe', 'steps.store', 'steps.spend'];
const CHECK_COUNT = 4;

interface Secret {
  entropy: Uint8Array;
  words: string[];
  addresses: VaultAddress[];
  source: EntropySource;
  diceCount: number;
}

type BarcodeDetectorLike = new (opts?: { formats?: string[] }) => { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };

export interface AppDeps {
  root: HTMLElement;
  crypto?: CryptoLike;
  win?: Window & typeof globalThis;
}

export class VaultApp {
  readonly root: HTMLElement;
  readonly crypto: CryptoLike;
  readonly win: Window & typeof globalThis;
  step = 0;
  words: WordCount = 12;
  addrCount: 1 | 5 = 1;
  rolls = '';
  diceOnly = false;
  secret: Secret | null = null;
  /** The public deposit address, kept after the wipe for the Store step (never anything secret). Dropped on Finish. */
  deposit: string | null = null;
  paperMode: 'print' | 'hand' | null = null;
  secretQr = false;
  paper: Paper = 'a4';
  positions: number[] = [];
  checked = false;
  scanned: 'ok' | 'wrong' | null = null;
  wiped = false;
  finished = false;
  notice: StringKey | null = null;
  snapshot0: StorageSnapshot | null = null;
  storageResult: string[] | null = null;
  busy = false;
  printTarget: 'none' | 'sheet' | 'template' = 'none';
  #sheet: HTMLElement | null = null;
  #template: HTMLElement | null = null;
  #stopScan: (() => void) | null = null;
  #onlineEl: HTMLElement | null = null;
  #watchOffline: HTMLElement | null = null;

  constructor(deps: AppDeps) {
    this.root = deps.root;
    this.win = deps.win ?? window;
    this.crypto = deps.crypto ?? requireCrypto();
    this.paper = defaultPaper(this.win.navigator.language);
  }

  /* ------------------------------------------------------------------ lifecycle */

  start(): void {
    void snapshotStorage(this.win).then((s) => (this.snapshot0 = s));
    const w = this.win;
    w.addEventListener('pagehide', () => this.wipe());
    w.addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) {
        this.reset();
        this.notice = 'app.restarted';
        this.render();
      }
    });
    w.document.addEventListener('visibilitychange', () => {
      if (w.document.visibilityState === 'hidden' && this.secret) w.document.body.classList.add('veil');
    });
    w.addEventListener('online', () => this.updateOnline());
    w.addEventListener('offline', () => this.updateOnline());
    w.addEventListener('afterprint', () => this.setPrint(this.defaultPrint()));
    this.render();
  }

  /** Overwrites and drops every secret this page holds. Safe to call any time, any number of times. */
  wipe(): void {
    this.#stopScan?.();
    this.#stopScan = null;
    if (this.secret) {
      this.secret.entropy.fill(0);
      wipeWords(this.secret.words);
      this.secret.addresses.length = 0;
      this.secret = null;
    }
    this.rolls = '';
    this.positions = [];
    for (const n of [this.#sheet, this.#template]) {
      scrub(n);
      n?.remove();
    }
    this.#sheet = this.#template = null;
    this.root.querySelectorAll('.secret, textarea, input').forEach((n) => scrub(n));
    this.root.querySelectorAll('input, textarea').forEach((n) => ((n as HTMLInputElement).value = ''));
    this.win.document.body.classList.remove('veil');
    this.setPrint('none');
  }

  reset(): void {
    this.wipe();
    this.step = 0;
    this.words = 12;
    this.addrCount = 1;
    this.diceOnly = false;
    this.paperMode = null;
    this.secretQr = false;
    this.checked = false;
    this.scanned = null;
    this.wiped = false;
    this.finished = false;
    this.storageResult = null;
    this.deposit = null;
  }

  go(step: number): void {
    this.#stopScan?.();
    this.#stopScan = null;
    this.step = Math.max(0, Math.min(STEPS.length - 1, step));
    this.notice = null;
    this.render();
  }

  /* ------------------------------------------------------------------ rendering */

  render(): void {
    const doc = this.win.document;
    // The words' hosts, and the Store step's address and Watch link (public, but dropped as soon as they leave the screen).
    this.root.querySelectorAll('.secret-host, .public-host').forEach((n) => scrub(n));
    this.root.replaceChildren();
    this.#onlineEl = null;
    this.#watchOffline = null;
    const body = this.finished ? this.viewFinished() : this.viewStep();
    this.root.append(this.header(), body, h('p', { class: 'foot' }, t('app.version', { v: VERSION })));
    this.setPrint(this.defaultPrint());
    const h1 = this.root.querySelector('h1');
    if (h1 && doc.activeElement !== h1) h1.focus({ preventScroll: true });
    this.win.scrollTo?.(0, 0);
  }

  header(): HTMLElement {
    const dots = h('ol', { class: 'dots', 'aria-label': t('app.stepOf', { n: this.step + 1, total: STEPS.length }) });
    STEPS.forEach((k, i) => dots.append(h('li', { class: i < this.step || this.finished ? 'done' : i === this.step ? 'cur' : '', 'aria-current': i === this.step && !this.finished ? 'step' : null, title: t(k) }, h('span', { class: 'sr' }, t(k)))));
    return h('header', { class: 'bar' }, h('p', { class: 'brand' }, icon([...ICONS.lock]), t('app.name')), dots);
  }

  viewStep(): HTMLElement {
    const v = [this.vReady, this.vOffline, this.vMake, this.vPaper, this.vCheck, this.vWipe, this.vStore, this.vSpend][this.step]!.call(this);
    const card = h('main', { class: 'card', id: 'step-' + ['ready', 'offline', 'make', 'paper', 'check', 'wipe', 'store', 'spend'][this.step] });
    card.append(h('p', { class: 'kicker' }, t('app.stepOf', { n: this.step + 1, total: STEPS.length })));
    if (this.notice) card.append(h('p', { class: 'note', role: 'status' }, t(this.notice)));
    if (this.secret) card.append(h('p', { class: 'note veil-bar', id: 'veil-bar' }, t('app.veiled'), ' ', h('button', { type: 'button', class: 'link', id: 'unveil', onclick: () => this.win.document.body.classList.remove('veil') }, t('app.showAgain'))));
    for (const c of v) if (c !== null && c !== undefined && c !== false) card.append(c);
    return card;
  }

  title(key: StringKey, why: StringKey): Child[] {
    return [h('h1', { tabindex: '-1' }, t(key)), h('p', { class: 'why' }, t(why))];
  }

  nav(next: HTMLElement | null, back = true): HTMLElement {
    return h('div', { class: 'nav' }, next, back && this.step > 0 ? h('button', { type: 'button', class: 'link', id: 'back', onclick: () => this.go(this.step - 1) }, t('app.back')) : null);
  }

  /* 1 */
  vReady(): Child[] {
    const list = (title: StringKey, keys: StringKey[], cls: string): HTMLElement => h('section', { class: 'box ' + cls }, h('h2', {}, t(title)), h('ul', {}, ...keys.map((k) => h('li', {}, t(k)))));
    return [
      ...this.title('ready.title', 'ready.why'),
      list('ready.isTitle', ['ready.is1', 'ready.is2'], 'yes'),
      list('ready.notTitle', ['ready.not1', 'ready.not2'], 'no'),
      list('ready.needTitle', ['ready.need1', 'ready.need2', 'ready.need3'], 'need'),
      h('p', { class: 'quiet' }, t('ready.server')),
      this.nav(this.btn(t('ready.start'), () => this.go(1)), false),
    ];
  }

  btn(label: string, onclick: () => void, id = 'next', cls = 'btn'): HTMLButtonElement {
    return h('button', { type: 'button', class: cls, id, onclick }, label);
  }

  /* 2 */
  vOffline(): Child[] {
    const status = h('p', { class: 'online', id: 'online', role: 'status', 'aria-live': 'polite' });
    this.#onlineEl = status;
    const isFile = this.win.location.protocol === 'file:';
    const rung = (k: StringKey, txt: StringKey, here: boolean): HTMLElement => h('li', { class: here ? 'here' : '' }, h('b', {}, t(k)), h('span', {}, t(txt)), here ? h('em', {}, t('offline.here')) : null);
    const out: Child[] = [
      ...this.title('offline.title', 'offline.why'),
      status,
      h('p', { class: 'do' }, t('offline.doIt')),
      h('p', { class: 'quiet', id: 'online-advice' }),
      h('section', { class: 'box' }, h('h2', {}, t('offline.ladderTitle')), h('ol', { class: 'ladder' }, rung('offline.good', 'offline.goodText', !isFile), rung('offline.better', 'offline.betterText', isFile), rung('offline.best', 'offline.bestText', false)),
        isFile ? h('p', { class: 'quiet small' }, t('offline.fileNote')) : h('p', { class: 'small' }, h('a', { href: `dogejs-vault-${VERSION}.html`, download: `dogejs-vault-${VERSION}.html`, id: 'download' }, t('offline.download')))),
      this.nav(this.btn(t('app.next'), () => this.go(2))),
    ];
    queueMicrotask(() => this.updateOnline());
    return out;
  }

  updateOnline(): void {
    const wo = this.#watchOffline;
    if (wo && wo.isConnected) wo.hidden = this.win.navigator.onLine !== false;
    const el = this.#onlineEl;
    if (!el || !el.isConnected) return;
    const on = this.win.navigator.onLine !== false;
    el.className = 'online ' + (on ? 'is-on' : 'is-off');
    el.replaceChildren(icon([...(on ? ICONS.wifi : ICONS.wifiOff)]), t(on ? 'offline.statusOnline' : 'offline.statusOffline'));
    const adv = this.root.querySelector('#online-advice');
    adv?.replaceChildren(t(on ? 'offline.continueOnline' : 'offline.continueOffline'));
  }

  /* 3 */
  vMake(): Child[] {
    const out: Child[] = [...this.title('make.title', 'make.why')];
    if (this.secret) {
      const a = this.secret.addresses[0]!;
      out.push(
        h('p', { class: 'ok', role: 'status' }, icon([...ICONS.check]), t('make.ready')),
        h('figure', { class: 'addr' }, qrSvg(a.address, t('qr.address')), h('figcaption', {}, h('span', { class: 'lbl' }, t('make.addressLabel')), addrCode(a.address, 'deposit'))),
        h('p', { class: 'quiet' }, t('make.addressNote')),
        h('p', { class: 'quiet', id: 'source' }, t(`make.source.${this.secret.source}` as StringKey, { n: this.secret.diceCount })),
        this.nav(this.btn(t('make.next'), () => this.go(3))),
        h('p', { class: 'center' }, this.btn(t('make.again'), () => {
          this.wipe();
          this.render();
        }, 'again', 'link')),
      );
      return out;
    }
    const dice = h('textarea', { id: 'dice', rows: '3', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', inputmode: 'numeric', 'aria-describedby': 'dice-count' }) as HTMLTextAreaElement;
    dice.value = this.rolls;
    const count = h('p', { class: 'quiet', id: 'dice-count', 'aria-live': 'polite' });
    const only = h('input', { type: 'checkbox', id: 'dice-only' }) as HTMLInputElement;
    only.checked = this.diceOnly;
    const err = h('p', { class: 'err', id: 'make-err', role: 'alert' });
    const update = (): void => {
      const r = parseDice(dice.value);
      this.rolls = r.rolls;
      this.diceOnly = only.checked;
      count.textContent = r.invalid.length ? t('make.diceInvalid', { chars: r.invalid.join(' ') }) : t('make.diceCount', { n: r.rolls.length }) + (r.rolls.length ? ` (${diceBits(r.rolls.length)} bits)` : '');
      count.classList.toggle('err', r.invalid.length > 0);
    };
    dice.addEventListener('input', update);
    only.addEventListener('change', update);
    const radio = (name: string, value: string, label: StringKey, checked: boolean, on: () => void): HTMLElement => {
      const i = h('input', { type: 'radio', name, value, id: `${name}-${value}` }) as HTMLInputElement;
      i.checked = checked;
      i.addEventListener('change', on);
      return h('label', { class: 'opt', for: i.id }, i, t(label));
    };
    const diceBox = h('details', { class: 'more', id: 'dice-box', open: this.rolls.length > 0 || null },
      h('summary', {}, t('make.diceSummary')),
      h('p', { class: 'quiet' }, t('make.diceWhy')),
      h('label', { for: 'dice', class: 'lbl' }, t('make.diceLabel')), dice, count,
      h('label', { class: 'opt', for: 'dice-only' }, only, t('make.diceOnly', { min: MIN_DICE_ONLY })),
      h('p', { class: 'quiet small' }, t('make.diceOnlyWhy')));
    const adv = h('details', { class: 'more', id: 'make-adv' },
      h('summary', {}, t('app.advanced')),
      h('fieldset', {}, h('legend', {}, t('make.words')), radio('words', '12', 'make.words12', this.words === 12, () => (this.words = 12)), radio('words', '24', 'make.words24', this.words === 24, () => (this.words = 24)), h('p', { class: 'quiet small' }, t('make.wordsWhy'))),
      h('fieldset', {}, h('legend', {}, t('make.addresses')), radio('addrs', '1', 'make.addresses1', this.addrCount === 1, () => (this.addrCount = 1)), radio('addrs', '5', 'make.addresses5', this.addrCount === 5, () => (this.addrCount = 5)), h('p', { class: 'quiet small' }, t('make.addressesWhy'))));
    const go = this.btn(t('make.button'), () => void this.make(dice, err, go), 'make');
    out.push(diceBox, adv, err, this.nav(go));
    queueMicrotask(update);
    return out;
  }

  async make(dice: HTMLTextAreaElement, err: HTMLElement, button: HTMLButtonElement): Promise<void> {
    if (this.busy) return;
    const r = parseDice(dice.value);
    err.textContent = '';
    if (r.invalid.length) {
      err.textContent = t('make.diceInvalid', { chars: r.invalid.join(' ') });
      return;
    }
    if (this.diceOnly && r.rolls.length < MIN_DICE_ONLY) {
      err.textContent = t('make.diceOnlyShort', { min: MIN_DICE_ONLY, n: r.rolls.length });
      return;
    }
    this.busy = true;
    button.disabled = true;
    button.textContent = t('make.working');
    try {
      const { entropy, source } = await makeEntropy({ words: this.words, rolls: r.rolls, diceOnly: this.diceOnly, crypto: this.crypto });
      const keys = await vaultFromEntropy(entropy, this.addrCount);
      // Independent second derivation from the words themselves (catches any slip between the two paths).
      const again = await addressesFromPhrase(keys.words.join(' '), keys.addresses.length);
      if (again.some((a, i) => a.address !== keys.addresses[i]!.address)) throw new Error('address self-check failed');
      this.wipe();
      this.secret = { entropy, words: keys.words, addresses: keys.addresses, source, diceCount: r.rolls.length };
      this.deposit = keys.addresses[0]!.address;
      this.checked = false;
      this.scanned = null;
      this.positions = pickPositions(keys.words.length, CHECK_COUNT, this.crypto);
      dice.value = '';
      this.rolls = '';
    } catch (e) {
      err.textContent = t('app.error', { msg: e instanceof Error ? e.message : String(e) });
    } finally {
      this.busy = false;
    }
    this.render();
  }

  /* 4 */
  vPaper(): Child[] {
    const sec = this.secret;
    if (!sec) return this.lost();
    const out: Child[] = [...this.title('paper.title', 'paper.why')];
    const choice = (mode: 'print' | 'hand', ic: readonly string[], label: StringKey, why: StringKey): HTMLElement =>
      h('button', { type: 'button', class: 'choice' + (this.paperMode === mode ? ' on' : ''), id: 'mode-' + mode, 'aria-pressed': String(this.paperMode === mode), onclick: () => { this.paperMode = mode; this.render(); } }, icon([...ic]), h('b', {}, t(label)), h('span', {}, t(why)));
    if (!this.paperMode) {
      out.push(h('div', { class: 'choices' }, choice('print', ICONS.printer, 'paper.print', 'paper.printWhy'), choice('hand', ICONS.pen, 'paper.hand', 'paper.handWhy')));
      out.push(this.printerAdvice(), this.nav(null));
      return out;
    }
    if (this.paperMode === 'print') {
      const qrBox = h('input', { type: 'checkbox', id: 'secret-qr' }) as HTMLInputElement;
      qrBox.checked = this.secretQr;
      qrBox.addEventListener('change', () => {
        this.secretQr = qrBox.checked;
        this.buildSheet();
      });
      this.buildSheet();
      out.push(
        this.printerAdvice(),
        this.paperSize(),
        h('p', { class: 'lbl' }, t('paper.preview')),
        h('p', { class: 'quiet small' }, t('paper.foldHelp')),
        h('ul', { class: 'parts quiet small', id: 'parts' }, h('li', {}, h('b', {}, '1'), t('paper.part1')), h('li', {}, h('b', {}, '2'), t('paper.part2')), h('li', {}, h('b', {}, '3'), t('paper.part3'))),
        h('div', { class: 'preview secret-host', id: 'preview' }, this.#sheet),
        h('div', { class: 'nav two' }, this.btn(t('paper.printButton'), () => this.print('sheet'), 'print'), this.btn(t('paper.printed'), () => this.go(4), 'next', 'btn alt')),
        h('details', { class: 'more', id: 'print-adv' }, h('summary', {}, t('app.advanced')), h('label', { class: 'opt', for: 'secret-qr' }, qrBox, t('paper.secretQr')), h('p', { class: 'quiet small' }, t('paper.secretQrWhy'))),
      );
    } else {
      const grid = h('ol', { class: 'hand secret', id: 'hand-words', 'aria-label': t('paper.handTitle') });
      sec.words.forEach((w, i) => grid.append(h('li', {}, h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'w' }, w))));
      this.buildTemplate();
      out.push(
        h('h2', {}, t('paper.handTitle')),
        h('p', { class: 'quiet' }, t('paper.handHelp')),
        h('div', { class: 'secret-host' }, grid),
        h('p', { class: 'quiet' }, t('paper.handAddress')),
        h('p', { class: 'hand-addr' }, h('span', { class: 'lbl' }, t('make.addressLabel')), addrCode(sec.addresses[0]!.address, 'hand-address')),
        h('section', { class: 'box' }, h('h2', {}, t('paper.handTemplate')), h('p', { class: 'quiet small' }, t('paper.handTemplateWhy')), this.paperSize(), this.btn(t('paper.printButton'), () => this.print('template'), 'print-template', 'btn alt')),
        h('p', { class: 'never' }, t('paper.never')),
        h('div', { class: 'nav' }, this.btn(t('paper.handDone'), () => this.go(4))),
      );
    }
    out.push(h('p', { class: 'center' }, this.btn(t('paper.otherWay'), () => { this.paperMode = this.paperMode === 'print' ? 'hand' : 'print'; this.render(); }, 'other-way', 'link')), this.nav(null));
    return out;
  }

  paperSize(): HTMLElement {
    const opt = (v: Paper, label: StringKey): HTMLElement => {
      const i = h('input', { type: 'radio', name: 'paper', value: v, id: 'paper-' + v }) as HTMLInputElement;
      i.checked = this.paper === v;
      i.addEventListener('change', () => {
        this.paper = v;
        this.render();
        this.root.querySelector<HTMLInputElement>('#paper-' + v)?.focus();
      });
      return h('label', { class: 'seg-o', for: i.id }, i, h('span', {}, t(label)));
    };
    return h('fieldset', { class: 'seg', id: 'paper-size' }, h('legend', {}, t('paper.size')), opt('a4', 'paper.a4'), opt('letter', 'paper.letter'));
  }

  printerAdvice(): HTMLElement {
    return h('section', { class: 'box', id: 'printer-advice' }, h('h2', {}, t('paper.printerTitle')), h('ul', {}, h('li', {}, t('paper.printer1')), h('li', {}, t('paper.printer2')), h('li', {}, t('paper.printer3')), h('li', {}, t('paper.never'))));
  }

  defaultPrint(): 'none' | 'sheet' | 'template' {
    if (this.finished || !this.secret) return 'none';
    if (this.step === 3 && this.paperMode === 'print') return 'sheet';
    if (this.step === 3 && this.paperMode === 'hand') return 'template';
    return 'none';
  }

  setPrint(target: 'none' | 'sheet' | 'template'): void {
    this.printTarget = target;
    this.win.document.body.dataset.print = target;
  }

  print(target: 'sheet' | 'template'): void {
    this.setPrint(target);
    this.win.print();
  }

  today(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** The printed sheet. Exactly one copy of the words exists in it (and nowhere else in what is printed). */
  buildSheet(): void {
    const sec = this.secret;
    if (!sec) return;
    const old = this.#sheet;
    this.#sheet = renderSheet({ words: sec.words, addresses: sec.addresses, date: this.today(), version: VERSION, secretQr: this.secretQr, paper: this.paper, id: 'sheet' });
    if (old) {
      old.replaceWith(this.#sheet);
      scrub(old);
    }
  }

  buildTemplate(): void {
    const sec = this.secret;
    if (!sec) return;
    scrub(this.#template);
    this.#template?.remove();
    this.#template = renderSheet({ words: null, count: sec.words.length, addresses: sec.addresses, date: '', version: VERSION, secretQr: false, paper: this.paper, id: 'template' });
    this.win.document.body.append(this.#template);
  }

  /* 5 */
  vCheck(): Child[] {
    const sec = this.secret;
    if (!sec) return this.lost();
    const out: Child[] = [...this.title('check.title', 'check.why')];
    if (this.checked) {
      out.push(h('p', { class: 'ok', role: 'status', id: 'check-ok' }, icon([...ICONS.check]), t('check.ok')));
    } else {
      const coarse = this.win.matchMedia?.('(pointer: coarse)').matches === true;
      const fields = this.positions.map((p) => {
        const id = `w${p + 1}`;
        const input = h('input', { id, type: 'text', class: 'word', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-lpignore': 'true', 'data-1p-ignore': 'true', inputmode: coarse ? 'none' : 'text', enterkeyhint: 'next', 'aria-describedby': id + '-err' }) as HTMLInputElement;
        return { p, input, err: h('p', { class: 'err', id: id + '-err' }) };
      });
      let active: HTMLInputElement | null = fields[0]?.input ?? null;
      fields.forEach((f) => f.input.addEventListener('focus', () => (active = f.input)));
      const form = h('form', { class: 'check', id: 'check-form', autocomplete: 'off', novalidate: true });
      form.append(h('p', {}, t('check.prompt')));
      for (const f of fields) form.append(h('div', { class: 'field' }, h('label', { for: f.input.id }, t('check.word', { n: f.p + 1, total: sec.words.length })), f.input, f.err));
      if (coarse) {
        // Laid out like a phone keyboard (three rows), so letters are where people expect them.
        const pad = h('div', { class: 'pad', role: 'group', 'aria-label': t('check.letters') });
        const key = (ch: string): HTMLElement => h('button', { type: 'button', class: 'key', onclick: () => { if (active) { active.value += ch; active.focus(); } } }, ch);
        for (const row of ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']) pad.append(h('div', { class: 'pad-row' }, ...[...row].map(key)));
        pad.lastElementChild!.append(h('button', { type: 'button', class: 'key wide', onclick: () => { if (active) { active.value = active.value.slice(0, -1); active.focus(); } } }, t('check.erase')));
        form.append(pad);
      }
      form.append(h('div', { class: 'nav' }, h('button', { type: 'submit', class: 'btn', id: 'check' }, t('check.button'))));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        let all = true;
        for (const f of fields) {
          const typed = f.input.value;
          let msg = '';
          if (!typed.trim()) msg = t('check.empty', { n: f.p + 1 });
          else if (!isListWord(typed)) msg = t('check.notInList', { word: typed.trim().slice(0, 20) });
          else if (!wordMatches(typed, sec.words[f.p]!)) msg = t('check.wrong', { n: f.p + 1 });
          f.err.textContent = msg;
          f.input.setAttribute('aria-invalid', msg ? 'true' : 'false');
          if (msg) all = false;
        }
        if (all) {
          for (const f of fields) f.input.value = '';
          this.checked = true;
          this.render();
        } else (fields.find((f) => f.input.getAttribute('aria-invalid') === 'true')?.input)?.focus();
      });
      out.push(form, h('p', { class: 'center' }, this.btn(t('check.backToWords'), () => this.go(3), 'to-words', 'link')));
    }
    const Detector = (this.win as unknown as { BarcodeDetector?: BarcodeDetectorLike }).BarcodeDetector;
    if (Detector && typeof this.win.navigator.mediaDevices?.getUserMedia === 'function') out.push(this.scanBox(Detector, sec.addresses[0]!.address));
    // Before the check passes, "Back to the words" is the way back; a second Back would go to the same place.
    out.push(this.nav(this.checked ? this.btn(t('app.next'), () => this.go(5)) : null, this.checked));
    return out;
  }

  scanBox(Detector: BarcodeDetectorLike, address: string): HTMLElement {
    const msg = h('p', { class: this.scanned === 'ok' ? 'ok' : this.scanned === 'wrong' ? 'err' : 'quiet', role: 'status' }, this.scanned === 'ok' ? t('check.scanOk') : this.scanned === 'wrong' ? t('check.scanWrong') : '');
    const video = h('video', { class: 'scan', playsinline: true, muted: true, hidden: true }) as HTMLVideoElement;
    const startBtn = this.btn(t('check.scan'), () => void startScan(), 'scan', 'btn alt');
    const startScan = async (): Promise<void> => {
      if (this.#stopScan) {
        this.#stopScan();
        return;
      }
      let stream: MediaStream;
      try {
        stream = await this.win.navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch {
        msg.textContent = t('check.scanFailed');
        return;
      }
      let live = true;
      const stop = (): void => {
        live = false;
        stream.getTracks().forEach((tr) => tr.stop());
        video.srcObject = null;
        video.hidden = true;
        startBtn.textContent = t('check.scan');
        this.#stopScan = null;
      };
      this.#stopScan = stop;
      video.srcObject = stream;
      video.hidden = false;
      startBtn.textContent = t('check.scanStop');
      await video.play().catch(() => undefined);
      const det = new Detector({ formats: ['qr_code'] });
      const tick = async (): Promise<void> => {
        if (!live) return;
        try {
          const codes = await det.detect(video);
          const raw = codes[0]?.rawValue?.trim();
          if (raw) {
            const addr = raw.replace(/^dogecoin:/i, '').split('?')[0];
            this.scanned = addr === address ? 'ok' : 'wrong';
            stop();
            msg.className = this.scanned === 'ok' ? 'ok' : 'err';
            msg.textContent = t(this.scanned === 'ok' ? 'check.scanOk' : 'check.scanWrong');
            return;
          }
        } catch {
          /* keep trying */
        }
        this.win.setTimeout(() => void tick(), 250);
      };
      void tick();
    };
    return h('details', { class: 'more', id: 'scan-box', open: this.scanned ? true : null }, h('summary', {}, t('check.addressTitle')), h('p', { class: 'quiet small' }, t('check.addressWhy')), startBtn, video, msg);
  }

  /* 6 */
  vWipe(): Child[] {
    const out: Child[] = [...this.title('wipe.title', 'wipe.why')];
    if (!this.wiped) {
      out.push(this.nav(this.btn(t('wipe.button'), () => void this.doWipe(), 'wipe')));
      return out;
    }
    const proved = h('ul', { class: 'proved', id: 'proved' }, h('li', {}, icon([...ICONS.check]), t('wipe.provedMemory')));
    if (this.storageResult && this.storageResult.length === 0) proved.append(h('li', {}, icon([...ICONS.check]), t('wipe.provedStorage')));
    else if (this.storageResult) proved.append(h('li', { class: 'warn' }, t('wipe.changed', { parts: this.storageResult.join(', ') })));
    out.push(
      h('p', { class: 'ok', role: 'status', id: 'wiped' }, icon([...ICONS.check]), t('wipe.done')),
      h('section', { class: 'box' }, h('h2', {}, t('wipe.provedTitle')), proved),
      h('section', { class: 'box' }, h('h2', {}, t('wipe.todoTitle')), h('ol', { class: 'todo' }, h('li', {}, t('wipe.todo1')), h('li', {}, t('wipe.todo2')), h('li', {}, t('wipe.todo3')), h('li', {}, t('wipe.todo4')))),
      h('p', { class: 'quiet' }, t('wipe.limit')),
      this.nav(this.btn(t('app.next'), () => this.go(6)), false),
    );
    return out;
  }

  async doWipe(): Promise<void> {
    this.wipe();
    this.wiped = true;
    const after = await snapshotStorage(this.win);
    this.storageResult = this.snapshot0 ? storageChanges(this.snapshot0, after) : null;
    this.render();
  }

  /* 7 */
  vStore(): Child[] {
    return [
      ...this.title('store.title', 'store.why'),
      h('ul', { class: 'tips' }, h('li', {}, t('store.1')), h('li', {}, t('store.2')), h('li', {}, t('store.3')), h('li', {}, t('store.4'))),
      this.watchBox(),
      this.nav(this.btn(t('app.next'), () => this.go(7))),
    ];
  }

  /**
   * "Test with a small amount" and the way to watch the balance later. The Watch link carries only the public
   * deposit address, and exists only once the secrets are gone (this step comes after "Remove it now").
   * Following it is a navigation the visitor makes in a new tab; this page itself still makes no request.
   */
  watchBox(): HTMLElement {
    const box = h('section', { class: 'box watch public-host', id: 'watch-box' }, h('h2', {}, t('store.testTitle')), h('p', {}, t('store.test')));
    const addr = this.deposit;
    if (!addr || !this.wiped || this.secret) {
      box.append(h('p', {}, t('store.watch')));
      return box;
    }
    const isFile = this.win.location.protocol === 'file:';
    const href = `${isFile ? WATCH_URL : '../../watch/app/'}#add=${encodeURIComponent(addr)}&name=Paper%20vault`;
    // (the click handler reads the address when clicked, so no closure keeps a copy of it)
    const copyBtn = this.btn(t('store.copy'), () => void this.copyAddress(copyBtn), 'copy-address', 'btn alt small');
    const code = addrCode(addr, 'store-address');
    const offline = h('p', { class: 'quiet small', id: 'watch-offline' }, t('store.offline'));
    offline.hidden = this.win.navigator.onLine !== false;
    this.#watchOffline = offline;
    box.append(
      h('figure', { class: 'addr store' }, qrSvg(addr, t('qr.address')), h('figcaption', {}, h('span', { class: 'lbl' }, t('make.addressLabel')), code, copyBtn, h('span', { class: 'quiet small' }, t('store.qrNote')))),
      h('p', { class: 'watch-go' }, h('a', { href, target: '_blank', rel: 'noopener noreferrer', id: 'watch-link', class: 'btn alt' }, t('store.watchLink'))),
      h('p', { class: 'quiet small', id: 'watch-reveals' }, t('store.reveals')),
      offline,
    );
    return box;
  }

  /** Copies the public deposit address (and nothing else) when the visitor asks. Falls back to selecting it. */
  async copyAddress(button: HTMLButtonElement): Promise<void> {
    const addr = this.deposit;
    const code = this.root.querySelector('#store-address');
    if (!addr || !code) return;
    try {
      await this.win.navigator.clipboard.writeText(addr);
      button.textContent = t('store.copied');
    } catch {
      this.win.getSelection()?.selectAllChildren(code);
      button.textContent = t('store.copyByHand');
    }
  }

  /* 8 */
  vSpend(): Child[] {
    const isFile = this.win.location.protocol === 'file:';
    return [
      ...this.title('spend.title', 'spend.why'),
      h('ol', { class: 'todo' }, h('li', {}, t('spend.1')), h('li', {}, t('spend.2')), h('li', {}, t('spend.3')), h('li', {}, t('spend.4'))),
      h('p', { class: 'quiet' }, t('spend.whyUsed')),
      isFile ? null : h('p', { class: 'quiet small' }, h('a', { href: '../../wallet/', rel: 'noreferrer' }, t('spend.walletLink'))),
      this.nav(this.btn(t('spend.finish'), () => this.finish(), 'finish')),
    ];
  }

  finish(): void {
    this.wipe();
    this.deposit = null;
    this.finished = true;
    this.render();
  }

  viewFinished(): HTMLElement {
    return h('main', { class: 'card', id: 'step-done' }, h('h1', { tabindex: '-1' }, t('spend.finished')), h('div', { class: 'nav' }, this.btn(t('spend.again'), () => { this.reset(); this.render(); }, 'again', 'btn alt')));
  }

  lost(): Child[] {
    return [h('h1', { tabindex: '-1' }, t('app.restarted')), this.nav(this.btn(t('make.button'), () => this.go(2)), false)];
  }
}

/** Where Watch lives, for the downloaded file (on the site the link is relative). */
export const WATCH_URL = 'https://dogejs.com/watch/app/';

/**
 * An address in groups of four characters, for reading and copying by hand. The groups are separate elements spaced
 * by CSS, so the text (and a copy of it) has no spaces.
 */
export function addrCode(address: string, id: string): HTMLElement {
  const code = h('code', { id, class: 'grp' });
  for (let i = 0; i < address.length; i += 4) code.append(h('span', {}, address.slice(i, i + 4)));
  return code;
}

/* -------------------------------------------------------------------- the sheet */

export type Paper = 'a4' | 'letter';

/** Letter where it is the usual size (by the browser's region), A4 everywhere else. */
export function defaultPaper(lang: string | undefined): Paper {
  const region = /-([A-Za-z]{2})\b/.exec(lang ?? '')?.[1]?.toUpperCase();
  return region && ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'PR', 'GT', 'CR', 'PA', 'DO', 'SV'].includes(region) ? 'letter' : 'a4';
}

export interface SheetInput {
  /** The words, or null for the blank hand-writing form. */
  words: string[] | null;
  /** Number of numbered lines on the blank form. */
  count?: number;
  addresses: VaultAddress[];
  date: string;
  version: string;
  secretQr: boolean;
  paper: Paper;
  id: string;
  /** Marks the sheet as an example (product page pictures only). */
  example?: boolean;
}

/**
 * Builds the A4/Letter sheet (or the blank form): three equal parts, so it folds like a letter.
 *   top: the public deposit address and its QR code
 *   middle: the numbered words (the only copy of the words in what is printed)
 *   bottom: how to restore, the date, notes
 * Fold 1 brings the bottom up over the words; fold 2 puts the words behind the address.
 */
export function renderSheet(o: SheetInput): HTMLElement {
  const first = o.addresses[0]!;
  const n = o.words ? o.words.length : (o.count ?? 12);
  const sheet = h('article', { class: `sheet ${o.paper}` + (o.words ? '' : ' blank') + (n > 12 ? ' w24' : '') + (o.example ? ' example' : ''), id: o.id, 'aria-label': t('sheet.title') });
  const pub = h('section', { class: 'third pub' },
    h('header', {}, h('b', {}, t('sheet.title')), h('span', {}, o.date ? t('sheet.made', { date: o.date, v: o.version }) : t('sheet.date') + ': ____________')),
    h('div', { class: 'pub-in' }, qrSvg(first.address, t('qr.address')), h('div', { class: 'pub-txt' }, h('h2', {}, t('sheet.send')), h('p', { class: 'saddr' }, first.address), h('p', { class: 'small' }, t('sheet.sendNote')),
      o.addresses.length > 1 ? h('div', { class: 'more-addr' }, h('b', {}, t('sheet.more')), h('ol', { start: '2' }, ...o.addresses.slice(1).map((a) => h('li', {}, a.address)))) : null)));
  if (o.example) pub.prepend(h('p', { class: 'example-tag' }, t('sheet.example')));
  const words = h('ol', { class: 'words' });
  for (let i = 0; i < n; i++) words.append(h('li', {}, h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'w' }, o.words ? o.words[i]! : '')));
  const sec = h('section', { class: 'third sec' + (o.words ? ' secret' : '') },
    h('p', { class: 'line l2' }, h('span', {}, t('sheet.fold2'))),
    h('h2', {}, t(o.words ? 'sheet.secret' : 'sheet.secretBlank')), h('p', { class: 'small' }, t('sheet.secretNote')),
    h('div', { class: 'sec-in' }, words, o.words && o.secretQr ? h('figure', { class: 'wqr' }, qrSvg(o.words.join(' '), t('qr.words'), 'M'), h('figcaption', {}, t('sheet.secretQr'))) : null));
  const notes = h('section', { class: 'third notes' },
    h('p', { class: 'line l1' }, h('span', {}, t('sheet.fold1'))),
    h('p', { class: 'small restore' }, t('sheet.restore')),
    h('h2', {}, t('sheet.notes')), h('div', { class: 'lines' }, h('i'), h('i'), h('i'), h('i')));
  sheet.append(pub, sec, notes);
  return sheet;
}
