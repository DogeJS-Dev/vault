#!/usr/bin/env python3
"""Browser tests of the DogeJS Vault (real Chrome through Playwright).

Run:   python3 e2e/run.py            (after `node build.mjs`; serves ../website/site on VAULT_E2E_PORT, default 9321)

What it proves, each in a fresh browser profile:
  1. Hosted page, online: the whole flow (print path); zero network requests after load; the printed sheet renders
     to one page at A4 and at Letter and each recovery word is in the PDF text exactly as often as in the phrase
     (plus its uses in the sheet's own fixed text); after Finish the page, localStorage, sessionStorage, cookies,
     IndexedDB, Cache Storage and service workers are empty, and no two neighbouring words of the phrase are found
     anywhere in the browser profile folder on disk (checked again after the browser is closed).
  2. The same with the network turned off right after load (hand-writing path, blank form PDF without words).
  3. The single downloadable file from file:// with the network off from the start (24 words, 5 addresses).
  4. Restore in the BUILT DogeJS Wallet (site/wallet/app/): its receive address equals the vault's deposit
     address, and its watch-only xpub derives the vault's first 5 addresses (12 and 24 words).
  5. Touch screens: the on-page letter keys fill the check (no system keyboard); the camera check of the QR with
     a stand-in BarcodeDetector (right and wrong code).
  6. 320/390/820/1360 wide, light and dark: every step, no sideways scroll, no console errors, no CSP or Trusted
     Types violation, axe-core (WCAG 2.1 A/AA) on every step.
Screenshots: ./reports/ag2-shots/e2e/.  Exit code 1 on any failed check.
"""
import json, os, re, shutil, subprocess, sys, tempfile, time, socket
from playwright.sync_api import sync_playwright

PORT = int(os.environ.get('VAULT_E2E_PORT', 9321))
SITE_DIR = os.environ.get('SITE_DIR', '../website/site')
BASE = f'http://127.0.0.1:{PORT}'
APP = f'{BASE}/vault/app/'
WALLET = f'{BASE}/wallet/app/'
PKG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION = json.load(open(os.path.join(PKG, 'package.json')))['version']
SINGLE = os.path.join(SITE_DIR, 'vault/app', f'dogejs-vault-{VERSION}.html')
SHOTS = os.environ.get('VAULT_E2E_SHOTS', './reports/ag2-shots/e2e')
AXE = os.environ.get('AXE_JS', '/path/to/dogejs')
PIN = '382915'
os.makedirs(SHOTS, exist_ok=True)
N = {'ok': 0, 'bad': 0}
LOG = []


def check(cond, what):
    N['ok' if cond else 'bad'] += 1
    line = ('PASS ' if cond else 'FAIL ') + what
    LOG.append(line)
    print(line, flush=True)


def start_server():
    s = socket.socket()
    if s.connect_ex(('127.0.0.1', PORT)) == 0:
        s.close()
        return None
    s.close()
    p = subprocess.Popen([sys.executable, 'tools/strict_server.py', SITE_DIR, str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        time.sleep(0.1)
        s = socket.socket()
        if s.connect_ex(('127.0.0.1', PORT)) == 0:
            s.close()
            return p
    raise SystemExit('server did not start')


class Watch:
    """Console errors, page errors, CSP/Trusted Types reports and every request of a page."""

    def __init__(self, page):
        self.msgs, self.reqs = [], []
        page.on('console', lambda m: self.msgs.append(f'{m.type}: {m.text}'))
        page.on('pageerror', lambda e: self.msgs.append(f'pageerror: {e}'))
        page.on('request', lambda r: self.reqs.append(r.url))

    def bad(self):
        return [m for m in self.msgs if m.startswith(('error', 'pageerror', 'warning')) or 'Content Security Policy' in m or 'TrustedHTML' in m or 'Trusted Type' in m]


def step_id(page):
    return page.eval_on_selector('main', 'm => m.id')


def go_make(page, words=12, addrs=1, dice=None, dice_only=False):
    page.wait_for_selector('#step-ready')
    page.click('#next')
    page.wait_for_selector('#step-offline')
    page.click('#next')
    page.wait_for_selector('#step-make')
    if words == 24 or addrs == 5:
        page.click('#make-adv summary')
        if words == 24:
            page.check('#words-24')
        if addrs == 5:
            page.check('#addrs-5')
    if dice:
        page.click('#dice-box summary')
        page.fill('#dice', dice)
        if dice_only:
            page.check('#dice-only')
    page.click('#make')
    page.wait_for_selector('#deposit', timeout=30000)
    return page.inner_text('#deposit')


def sheet_words(page, sel):
    return page.eval_on_selector_all(sel, 'ns => ns.map(n => n.textContent)')


def pdf_text(path):
    return subprocess.run(['pdftotext', '-layout', path, '-'], capture_output=True, text=True, check=True).stdout


def pdf_info(path):
    out = subprocess.run(['pdfinfo', path], capture_output=True, text=True, check=True).stdout
    pages = int(re.search(r'Pages:\s+(\d+)', out).group(1))
    size = re.search(r'Page size:\s+([\d.]+) x ([\d.]+)', out)
    return pages, (round(float(size.group(1))), round(float(size.group(2))))


SIZES = {'a4': (595, 842), 'letter': (612, 792)}


def check_pdf(page, path, paper, words, static_sel, label):
    """One page of the right size; every phrase word appears exactly (count in phrase + count in the fixed text)."""
    page.pdf(path=path, prefer_css_page_size=True, print_background=True)
    pages, size = pdf_info(path)
    check(pages == 1 and size == SIZES[paper], f'{label}: one {paper.upper()} page ({pages} page(s), {size} pt)')
    text = pdf_text(path).lower()
    static = page.evaluate('''sel => { const s = document.querySelector(sel).cloneNode(true); s.querySelectorAll('.words .w').forEach(n => n.textContent = ''); return s.textContent.toLowerCase(); }''', static_sel)
    tok = lambda s: re.findall(r'[a-z]+', s)
    tp, ts = tok(text), tok(static)
    ok = all(tp.count(w) == ts.count(w) + words.count(w) for w in set(words))
    check(ok, f'{label}: each recovery word is in the PDF text exactly as often as in the phrase ({len(words)} words)')
    if words and words[0]:
        seq = re.findall(r'\b(\d{1,2})\s+([a-z]+)\b', text)
        nums = {int(n): w for n, w in seq if w in words and 1 <= int(n) <= len(words)}
        check(all(nums.get(i + 1) == w for i, w in enumerate(words)), f'{label}: the words are numbered 1-{len(words)} in order')
    return text


def check_paper(page, words, tag, n):
    pos = [int(re.search(r'\d+', page.inner_text(f'label[for="{i}"]')).group()) - 1 for i in page.eval_on_selector_all('input.word', 'ns => ns.map(n => n.id)')]
    check(len(pos) == 4 and len(set(pos)) == 4, f'{tag}: four different word positions are asked ({[p + 1 for p in pos]})')
    return pos


def type_check(page, words, pos, wrong_first=True):
    ids = page.eval_on_selector_all('input.word', 'ns => ns.map(n => n.id)')
    if wrong_first:
        for i, p in zip(ids, pos):
            page.fill('#' + i, words[p])
        bad = 'zoo' if words[pos[1]] != 'zoo' else 'abandon'
        page.fill('#' + ids[1], bad)
        page.click('#check')
        check(page.query_selector('#check-ok') is None and 'That is not word' in page.inner_text(f'#{ids[1]}-err'), 'a wrong word is caught and named')
    for i, p in zip(ids, pos):
        page.fill('#' + i, words[p])
    page.click('#check')
    page.wait_for_selector('#check-ok')


def finish_flow(page, w, tag):
    page.click('#next')
    page.wait_for_selector('#step-wipe')
    page.click('#wipe')
    page.wait_for_selector('#wiped')
    proved = page.inner_text('#proved')
    check('saved nothing in the browser' in proved, f'{tag}: the page proves on screen that it stored nothing ("{proved.splitlines()[-1][:70]}…")')
    page.click('#next')
    page.wait_for_selector('#step-store')
    page.click('#next')
    page.wait_for_selector('#step-spend')
    page.click('#finish')
    page.wait_for_selector('#step-done')


def storage_state(page):
    return page.evaluate('''async () => ({
        local: localStorage.length, session: sessionStorage.length, cookie: document.cookie,
        idb: indexedDB.databases ? (await indexedDB.databases()).length : -1,
        caches: self.caches ? (await caches.keys()).length : -1,
        sw: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : -1 })''')


def pairs(words):
    return [f'{words[i]} {words[i + 1]}' for i in range(len(words) - 1)] + [f'{words[i]}\n{words[i + 1]}' for i in range(len(words) - 1)]


def grep_profile(folder, words):
    """Neighbouring phrase words (space or newline) and the joined phrase, in any file of the profile, as UTF-8 or UTF-16."""
    needles = [p.encode() for p in pairs(words)] + [p.encode('utf-16-le') for p in pairs(words)] + [' '.join(words).encode()]
    # A pair can also occur in the word list inside the page script (cached by Chrome): ignore pairs that are
    # neighbours in the BIP39 list itself (they are "word\nword" in the bundle).
    hits = []
    for root, _, files in os.walk(folder):
        for f in files:
            p = os.path.join(root, f)
            try:
                data = open(p, 'rb').read()
            except OSError:
                continue
            for n in needles:
                if n in data:
                    hits.append((p[len(folder):], n[:40]))
    return hits


def profile_contains(folder, needle):
    for root, _, files in os.walk(folder):
        for f in files:
            try:
                if needle in open(os.path.join(root, f), 'rb').read():
                    return True
            except OSError:
                pass
    return False


def bip39_neighbours(words):
    out = subprocess.run(['node', '--input-type=module', '-e', "import { englishWordlist as w } from '@dogejs/core'; process.stdout.write(JSON.stringify(w));"], capture_output=True, text=True, cwd=PKG, check=True).stdout
    wl = json.loads(out)
    return {f'{wl[i]}\n{wl[i + 1]}' for i in range(len(wl) - 1)}


def heap_strings(page, strings):
    """Forces garbage collection, takes a V8 heap snapshot and returns which of `strings` it contains.
    Used with the vault's addresses: they live beside the words and are unique to this vault, unlike single words
    (every BIP39 word is also in the word list inside the script), so they show whether the page let go of them."""
    cdp = page.context.new_cdp_session(page)
    cdp.send('HeapProfiler.enable')
    for _ in range(3):
        cdp.send('HeapProfiler.collectGarbage')
    chunks = []
    cdp.on('HeapProfiler.addHeapSnapshotChunk', lambda e: chunks.append(e['chunk']))
    cdp.send('HeapProfiler.takeHeapSnapshot', {'reportProgress': False})
    snap = ''.join(chunks)
    cdp.detach()
    return [x for x in strings if x in snap]


def derive_from_xpub(xpub, n):
    code = f"import {{ HDNode, dogecoin }} from '@dogejs/core'; "
    code = ("import { HDNode, mainnet } from '@dogejs/core'; const a = HDNode.fromExtendedKey(process.argv[1], mainnet).deriveChild(0); "
            "const out = []; for (let i = 0; i < Number(process.argv[2]); i++) out.push(a.deriveChild(i).toAddress()); process.stdout.write(JSON.stringify(out));")
    return json.loads(subprocess.run(['node', '--input-type=module', '-e', code, xpub, str(n)], capture_output=True, text=True, cwd=PKG, check=True).stdout)


def wallet_restore(browser, words, n_addr, tag):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    ext = []

    def route(r):
        if r.request.url.startswith(BASE + '/'):
            r.continue_()
        else:
            ext.append(r.request.url)
            r.abort()
    ctx.route('**/*', route)
    page = ctx.new_page()
    ws = lambda name, t=30000: page.wait_for_function(f'() => document.getElementById("main").dataset.screen === "{name}"', timeout=t)
    page.goto(WALLET)
    ws('welcome')
    ver = page.evaluate("fetch('build-info.json').then(r => r.json()).then(j => j.version + ' ' + j.buildHash.slice(0, 12))")
    page.click('button:text-is("Restore from recovery phrase")')
    ws('start')
    page.click('#start-real')
    ws('restore')
    page.fill('textarea.phrase-input', ' '.join(words))
    page.click('button:text-is("Continue")')
    ws('pin')
    page.wait_for_timeout(400)
    page.keyboard.type(PIN)
    page.wait_for_function('() => /Enter the same PIN again/.test(document.querySelector("#main").textContent)', timeout=20000)
    page.keyboard.type(PIN)
    ws('home', 90000)
    page.click('#tab-receive')
    ws('receive')
    recv = page.inner_text('#recv-address')
    page.click('#tab-more')
    page.wait_for_timeout(500)
    page.click('text=Watch-only export')
    ws('xpub')
    xpub = page.inner_text('.mono.xpub').strip()
    ctx.close()
    return recv, xpub, ver, ext


def run_axe(browser, url_or_file, steps_fn, tag):
    """axe-core on each step in a context with CSP bypassed (axe is injected; the page's own policy would refuse it)."""
    ctx = browser.new_context(viewport={'width': 1360, 'height': 900}, bypass_csp=True)
    page = ctx.new_page()
    page.goto(url_or_file)
    src = open(AXE).read()
    results = {}

    def scan(name):
        page.evaluate(src)
        r = page.evaluate("async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })).violations.map(v => v.id + ' (' + v.nodes.length + ')')")
        results[name] = r
    steps_fn(page, scan)
    ctx.close()
    bad = {k: v for k, v in results.items() if v}
    check(not bad, f'{tag}: axe-core WCAG 2.1 A/AA, {len(results)} screens, no violations ({bad})')


def main():
    server = start_server()
    neighbours = None
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])

            # ---------------------------------------------------------------- 1. hosted, online, print path
            prof = tempfile.mkdtemp(prefix='vault-prof-')
            ctx = p.chromium.launch_persistent_context(prof, channel='chrome', viewport={'width': 1360, 'height': 900}, locale='en-GB')
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            w = Watch(page)
            page.goto(APP)
            page.wait_for_selector('#step-ready')
            loaded = list(w.reqs)
            check(len(loaded) == 3 and all(u.startswith(APP) for u in loaded), f'hosted: the page loads 3 files from its own folder only ({[u[len(BASE):] for u in loaded]})')
            n_after_load = len(w.reqs)
            addr = go_make(page, words=12, addrs=5)
            check(re.fullmatch(r'D[1-9A-HJ-NP-Za-km-z]{33}', addr) is not None, f'hosted: a main-network deposit address is shown ({addr[:6]}…)')
            page.click('#next')
            page.wait_for_selector('#step-paper')
            page.click('#mode-print')
            check(page.is_checked('#paper-a4'), 'hosted: A4 is the default paper for en-GB')
            words = sheet_words(page, '#sheet .words .w')
            addrs5 = [addr] + page.eval_on_selector_all('#sheet .more-addr li', 'ns => ns.map(n => n.textContent)')
            check(len(words) == 12 and len(addrs5) == 5, 'hosted: the sheet holds 12 words and 5 addresses')
            check(page.eval_on_selector('#sheet', 's => s.querySelectorAll("svg.qr").length') == 1, 'hosted: no QR code of the words unless asked (only the address QR)')
            for paper in ('a4', 'letter'):
                page.check(f'#paper-{paper}')
                check_pdf(page, f'{SHOTS}/sheet-12-{paper}.pdf', paper, words, '#sheet', f'printed sheet, 12 words, {paper}')
            page.click('#print-adv summary')
            page.check('#secret-qr')
            check(page.eval_on_selector('#sheet', 's => s.querySelectorAll("svg.qr").length') == 2, 'hosted: the words QR appears only after ticking the Advanced option')
            page.uncheck('#secret-qr')
            before = heap_strings(page, addrs5)
            check(len(before) == 5, f'heap control: while the vault is open its 5 addresses are in the JS heap ({len(before)})')
            page.screenshot(path=f'{SHOTS}/hosted-paper-1360.png', full_page=True)
            page.click('#next')
            page.wait_for_selector('#step-check')
            pos = check_paper(page, words, 'hosted', 12)
            type_check(page, words, pos)
            finish_flow(page, w, 'hosted')
            check(len(w.reqs) == n_after_load, f'hosted: zero network requests after the page loaded ({w.reqs[n_after_load:][:3]})')
            st = storage_state(page)
            check(st == {'local': 0, 'session': 0, 'cookie': '', 'idb': 0, 'caches': 0, 'sw': 0}, f'hosted: storage empty after a full run {st}')
            check(ctx.cookies() == [], 'hosted: the browser holds no cookie for any site')
            html = page.content()
            check(not any(x in html for x in pairs(words)) and ' '.join(words) not in html, 'hosted: no two neighbouring words of the phrase are left in the page')
            left = heap_strings(page, addrs5)
            check(not left, f'hosted: after Finish and garbage collection none of the vault\'s strings (its 5 addresses) is left in the JS heap ({left})')
            check(not w.bad(), f'hosted: no console errors, CSP or Trusted Types reports ({w.bad()[:3]})')
            ctx.close()
            neighbours = bip39_neighbours(words)
            hits = [h for h in grep_profile(prof, words) if h[1].decode('utf-8', 'ignore') not in neighbours]
            check(profile_contains(prof, b'/vault/app/'), 'profile control: the search does find what the browser did save (the page address in its history)')
            check(not hits, f'hosted: the browser profile folder on disk holds none of the phrase after the browser closed ({hits[:3]})')
            shutil.rmtree(prof, ignore_errors=True)
            r1 = (words, addrs5)

            # ---------------------------------------------------------------- 2. hosted, network off after load, hand path
            prof = tempfile.mkdtemp(prefix='vault-prof-')
            ctx = p.chromium.launch_persistent_context(prof, channel='chrome', viewport={'width': 390, 'height': 844}, locale='en-US')
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            w = Watch(page)
            page.goto(APP)
            page.wait_for_selector('#step-ready')
            n0 = len(w.reqs)
            ctx.set_offline(True)
            page.click('#next')
            page.wait_for_selector('#step-offline')
            page.wait_for_function("() => document.querySelector('#online').textContent.includes('offline')")
            check(page.inner_text('#online') == 'This device is offline', 'offline: the page shows live that the device is offline')
            ctx.set_offline(False)
            page.wait_for_function("() => document.querySelector('#online').textContent.includes('online')")
            ctx.set_offline(True)
            page.wait_for_function("() => document.querySelector('#online').textContent.includes('offline')")
            check(True, 'offline: the status follows the network both ways')
            page.click('#next')
            page.wait_for_selector('#step-make')
            page.click('#dice-box summary')
            page.fill('#dice', '3 1 4 1 5 6 2 6 5 3 5')
            page.click('#make')
            page.wait_for_selector('#deposit')
            check('mixed with your 11 dice rolls' in page.inner_text('#source'), 'offline: the dice rolls are mixed in and the page says so')
            page.click('#next')
            page.click('#mode-hand')
            words2 = sheet_words(page, '#hand-words .w')
            check(len(words2) == 12 and page.is_checked('#paper-letter'), 'offline: 12 big numbered words to copy; Letter is the default for en-US')
            page.screenshot(path=f'{SHOTS}/offline-hand-390.png', full_page=True)
            for paper in ('letter', 'a4'):
                page.check(f'#paper-{paper}')
                t = check_pdf(page, f'{SHOTS}/blank-form-{paper}.pdf', paper, [], '#template', f'blank form, {paper}')
                tp = re.findall(r'[a-z]+', t)
                static = page.evaluate("document.querySelector('#template').textContent.toLowerCase()")
                ts = re.findall(r'[a-z]+', static)
                check(all(tp.count(x) == ts.count(x) for x in set(words2)), f'blank form, {paper}: holds none of the recovery words')
                check(page.inner_text('#hand-address') in pdf_text(f'{SHOTS}/blank-form-{paper}.pdf'), f'blank form, {paper}: carries the deposit address')
            page.click('#next')
            pos = check_paper(page, words2, 'offline', 12)
            type_check(page, words2, pos, wrong_first=False)
            finish_flow(page, w, 'offline')
            check(len(w.reqs) == n0, f'offline: zero requests after load ({w.reqs[n0:][:3]})')
            st = storage_state(page)
            check(st == {'local': 0, 'session': 0, 'cookie': '', 'idb': 0, 'caches': 0, 'sw': 0}, f'offline: storage empty {st}')
            check(not w.bad(), f'offline: no console errors ({w.bad()[:3]})')
            ctx.close()
            hits = [h for h in grep_profile(prof, words2) if h[1].decode('utf-8', 'ignore') not in bip39_neighbours(words2)]
            check(not hits, f'offline: the profile folder holds none of the phrase ({hits[:3]})')
            shutil.rmtree(prof, ignore_errors=True)

            # ---------------------------------------------------------------- 3. single file from file://, offline from the start
            ctx = browser.new_context(viewport={'width': 820, 'height': 1180}, offline=True)
            page = ctx.new_page()
            w = Watch(page)
            page.goto('file://' + SINGLE)
            page.wait_for_selector('#step-ready')
            page.click('#next')
            page.wait_for_selector('#step-offline')
            check('You are using the downloaded file' in page.inner_text('main') and page.query_selector('#download') is None, 'file://: the page knows it is the downloaded file (Better rung)')
            page.click('#next')
            page.wait_for_selector('#step-make')
            page.click('#make-adv summary')
            page.check('#words-24')
            page.check('#addrs-5')
            page.click('#make')
            page.wait_for_selector('#deposit')
            page.click('#next')
            page.click('#mode-print')
            words3 = sheet_words(page, '#sheet .words .w')
            addrs3 = [page.inner_text('#deposit') if page.query_selector('#deposit') else page.eval_on_selector('#sheet .saddr', 'n => n.textContent')] + page.eval_on_selector_all('#sheet .more-addr li', 'ns => ns.map(n => n.textContent)')
            for paper in ('a4', 'letter'):
                page.check(f'#paper-{paper}')
                check_pdf(page, f'{SHOTS}/sheet-24-{paper}.pdf', paper, words3, '#sheet', f'printed sheet, 24 words, {paper} (file://)')
            page.click('#next')
            pos = check_paper(page, words3, 'file://', 24)
            type_check(page, words3, pos, wrong_first=False)
            finish_flow(page, w, 'file://')
            other = [u for u in w.reqs if not u.startswith('file://')]
            check(not other and len(words3) == 24, f'file://: the whole flow with no network at all, 24 words ({other[:3]})')
            check(not w.bad(), f'file://: no console errors, CSP or Trusted Types reports ({w.bad()[:3]})')
            ctx.close()

            # ---------------------------------------------------------------- 4. restore in the built DogeJS Wallet
            for (wds, ads), tag in ((r1, '12 words'), ((words3, addrs3), '24 words')):
                recv, xpub, ver, ext = wallet_restore(browser, wds, 5, tag)
                check(recv == ads[0], f'wallet {ver}: restoring the vault ({tag}) shows the same receive address ({recv[:8]}… = {ads[0][:8]}…)')
                d = derive_from_xpub(xpub, 5)
                check(d == ads, f'wallet {ver}: its watch-only xpub gives the vault\'s first 5 addresses ({tag})')
                LOG.append(f'  (the wallet tried {len(ext)} outside requests, all blocked by the test: {sorted(set(u.split("/")[2] for u in ext))})')

            # ---------------------------------------------------------------- 5. touch letters and the camera check
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
            ctx.add_init_script("""
              window.__scanValue = null;
              window.BarcodeDetector = class { constructor() {} async detect() { return window.__scanValue ? [{ rawValue: window.__scanValue }] : []; } };
            """)
            page = ctx.new_page()
            w = Watch(page)
            page.goto(APP)
            addr = go_make(page)
            page.click('#next')
            page.click('#mode-hand')
            words4 = sheet_words(page, '#hand-words .w')
            page.click('#next')
            ids = page.eval_on_selector_all('input.word', 'ns => ns.map(n => n.id)')
            check(page.query_selector('.pad') is not None and all(page.get_attribute('#' + i, 'inputmode') == 'none' for i in ids), 'touch: letter keys on the page, the system keyboard is not used')
            pos = check_paper(page, words4, 'touch', 12)
            for i, p_ in zip(ids, pos):
                page.tap('#' + i)
                for ch in words4[p_]:
                    page.tap(f'.pad .key:text-is("{ch}")')
            page.screenshot(path=f'{SHOTS}/touch-check-390.png', full_page=True)
            page.tap('#check')
            page.wait_for_selector('#check-ok')
            check(True, 'touch: the four words typed with the on-page keys pass the check')
            page.click('#scan-box summary')
            page.evaluate('a => window.__scanValue = a', 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC')
            page.click('#scan')
            page.wait_for_function("() => document.querySelector('#scan-box').textContent.includes('not this vault')")
            check(True, 'camera: a QR code of another address is refused')
            page.evaluate('a => window.__scanValue = a', 'dogecoin:' + addr)
            page.click('#scan')
            page.wait_for_function("() => document.querySelector('#scan-box').textContent.includes('gives the right address')")
            check(True, 'camera: the QR code of the deposit address is accepted (BarcodeDetector stand-in, fake camera)')
            check(not w.bad(), f'touch: no console errors ({w.bad()[:3]})')
            ctx.close()

            # ---------------------------------------------------------------- 6. sizes, dark mode, axe
            for vw, vh in ((320, 640), (390, 844), (820, 1180), (1360, 900)):
                for scheme in (('light', 'dark') if vw == 390 else ('light',)):
                    ctx = browser.new_context(viewport={'width': vw, 'height': vh}, color_scheme=scheme, device_scale_factor=2 if vw <= 390 else 1)
                    page = ctx.new_page()
                    w = Watch(page)
                    page.goto(APP)
                    wide = []

                    def shot(name):
                        sw = page.evaluate('document.documentElement.scrollWidth')
                        if sw > vw:
                            wide.append((name, sw))
                        page.screenshot(path=f'{SHOTS}/{vw}-{scheme}-{name}.png', full_page=True)
                    page.wait_for_selector('#step-ready'); shot('1-ready')
                    page.click('#next'); page.wait_for_selector('#step-offline'); shot('2-offline')
                    page.click('#next'); page.wait_for_selector('#step-make'); page.click('#dice-box summary'); page.click('#make-adv summary'); shot('3-make')
                    page.click('#make'); page.wait_for_selector('#deposit'); shot('3b-made')
                    page.click('#next'); shot('4-paper')
                    page.click('#mode-print'); words5 = sheet_words(page, '#sheet .words .w')
                    page.click('#next'); page.wait_for_selector('#step-check'); shot('5-check')
                    pos = check_paper(page, words5, f'{vw}', 12)
                    type_check(page, words5, pos, wrong_first=False)
                    page.click('#next'); page.wait_for_selector('#step-wipe'); page.click('#wipe'); page.wait_for_selector('#wiped'); shot('6-wiped')
                    page.click('#next'); shot('7-store')
                    page.click('#next'); shot('8-spend')
                    page.click('#finish'); shot('9-done')
                    check(not wide, f'{vw} {scheme}: no sideways scroll on any step ({wide})')
                    check(not w.bad(), f'{vw} {scheme}: no console errors ({w.bad()[:3]})')
                    ctx.close()

            def axe_steps(page, scan):
                page.wait_for_selector('#step-ready'); scan('ready')
                page.click('#next'); scan('offline')
                page.click('#next'); page.click('#dice-box summary'); page.click('#make-adv summary'); scan('make')
                page.click('#make'); page.wait_for_selector('#deposit'); scan('made')
                page.click('#next'); scan('paper')
                page.click('#mode-print'); scan('print')
                page.click('#other-way'); scan('hand')
                page.click('#next'); scan('check')
                page.click('#check'); scan('check-errors')
                ws_ = sheet_words(page, '#hand-words .w') or []
                page.click('#to-words'); ws_ = sheet_words(page, '#hand-words .w'); page.click('#next')
                ids = page.eval_on_selector_all('input.word', 'ns => ns.map(n => n.id)')
                for i in ids:
                    page.fill('#' + i, ws_[int(i[1:]) - 1])
                page.click('#check'); page.wait_for_selector('#check-ok'); scan('checked')
                page.click('#next'); page.click('#wipe'); page.wait_for_selector('#wiped'); scan('wiped')
                page.click('#next'); scan('store')
                page.click('#next'); scan('spend')
                page.click('#finish'); scan('done')
            run_axe(browser, APP, axe_steps, 'hosted')

            # ---------------------------------------------------------------- 7. the product page states the real file hash
            info = json.load(open(os.path.join(SITE_DIR, 'vault/app/build-info.json')))
            ctx = browser.new_context(viewport={'width': 1360, 'height': 900})
            page = ctx.new_page()
            ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE) else r.abort())
            page.goto(BASE + '/vault/')
            shown = page.inner_text('#single-sha256').strip()
            href = page.get_attribute('a[download]', 'href')
            check(shown == info['singleFile']['sha256'] and href == 'app/' + info['singleFile']['path'], f'product page: the download link and its SHA-256 match the build ({shown[:12]}…)')
            body = page.evaluate("fetch('app/' + document.querySelector('a[download]').getAttribute('href').slice(4)).then(r => r.arrayBuffer()).then(b => crypto.subtle.digest('SHA-256', b)).then(d => [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join(''))")
            check(body == shown, 'product page: the file served at the link has exactly that SHA-256')
            ctx.close()
            browser.close()
    finally:
        if server:
            server.terminate()
    print(f"\nVAULT E2E: {N['ok']} passed, {N['bad']} failed")
    open(os.path.join(SHOTS, 'e2e.log'), 'w').write('\n'.join(LOG) + f"\n\nVAULT E2E: {N['ok']} passed, {N['bad']} failed\n")
    sys.exit(1 if N['bad'] else 0)


if __name__ == '__main__':
    main()
