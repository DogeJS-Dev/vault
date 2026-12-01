/**
 * DOM helpers. Text is only ever added as text nodes; there is no innerHTML anywhere in the vault (the page
 * enforces this with Trusted Types: `require-trusted-types-for 'script'; trusted-types 'none'`).
 */
import qrcode from 'qrcode-generator';

export type Child = Node | string | null | undefined | false;
export type Props = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') node.className = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

/** Overwrites the text of every text node under `node`, clears inputs and link targets, then empties it (best effort against leftovers in the DOM). */
export function scrub(node: Node | null | undefined): void {
  if (!node) return;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const t of texts) t.data = '';
  if (node instanceof Element) node.querySelectorAll('input, textarea').forEach((i) => ((i as HTMLInputElement).value = ''));
  if (node instanceof Element) node.querySelectorAll('a[href]').forEach((a) => a.removeAttribute('href'));
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** A QR code as an SVG element (built node by node; error correction M, 4-module quiet zone, black on white). */
export function qrSvg(text: string, label: string, ecc: 'L' | 'M' | 'Q' | 'H' = 'M'): SVGSVGElement {
  const qr = qrcode(0, ecc);
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const total = n + quiet * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && qr.isDark(r, c)) c++;
      d += `M${start + quiet} ${r + quiet}h${c - start}v1h${-(c - start)}z`;
    }
  }
  const svg = s('svg', { viewBox: `0 0 ${total} ${total}`, 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': label, class: 'qr' });
  svg.append(s('rect', { width: String(total), height: String(total), fill: '#fff' }), s('path', { d, fill: '#000' }));
  return svg;
}

/** A small inline icon (24x24, stroked). */
export function icon(paths: string[]): SVGSVGElement {
  const svg = s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'ic' });
  for (const p of paths) svg.append(s('path', { d: p }));
  return svg;
}

export const ICONS = {
  lock: ['M6 11h12v10H6z', 'M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11'],
  wifiOff: ['M3 3l18 18', 'M8.5 16.5a5 5 0 0 1 7 0', 'M5 12.5a10 10 0 0 1 4-2.4', 'M14.5 10.2a10 10 0 0 1 4.5 2.3', 'M2 8.8a15 15 0 0 1 5-3', 'M11 5.1a15 15 0 0 1 11 3.7', 'M12 20h.01'],
  wifi: ['M2 8.8a15 15 0 0 1 20 0', 'M5 12.5a10 10 0 0 1 14 0', 'M8.5 16.5a5 5 0 0 1 7 0', 'M12 20h.01'],
  printer: ['M7 9V3h10v6', 'M7 17H4v-7h16v7h-3', 'M7 14h10v7H7z'],
  pen: ['M4 20l4-1 11-11-3-3L5 16z', 'M14 6l3 3'],
  check: ['M5 12.5l4.5 4.5L19 7'],
  dot: ['M12 12h.01'],
} as const;
