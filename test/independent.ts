/**
 * An independent BIP39 + BIP32 + secp256k1 + P2PKH implementation written from the specifications, for the tests
 * only. It uses nothing from @dogejs/core or @noble/@scure: Node's crypto (SHA-256, HMAC-SHA512, PBKDF2,
 * RIPEMD-160) and BigInt arithmetic. Slow and not constant-time: never use it for real keys.
 * It is first checked against the published test vectors (BIP39 Trezor, BIP32 test vector 1, libdogecoin),
 * then used to cross-check the vault's own derivation.
 */
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

const mod = (a: bigint, m = P): bigint => ((a % m) + m) % m;
function inv(a: bigint): bigint {
  // Extended Euclid.
  let [lo, hi, x0, x1] = [mod(a), P, 1n, 0n];
  while (lo > 1n) {
    const q = hi / lo;
    [hi, lo] = [lo, hi - q * lo];
    [x1, x0] = [x0, x1 - q * x0];
  }
  return mod(x0);
}
type J = [bigint, bigint, bigint]; // Jacobian X, Y, Z (Z = 0: infinity)
function dbl([x, y, z]: J): J {
  if (z === 0n || y === 0n) return [0n, 1n, 0n];
  const s = mod(4n * x * y * y);
  const m = mod(3n * x * x);
  const x3 = mod(m * m - 2n * s);
  return [x3, mod(m * (s - x3) - 8n * y ** 4n), mod(2n * y * z)];
}
function add(a: J, b: J): J {
  if (a[2] === 0n) return b;
  if (b[2] === 0n) return a;
  const z1z1 = mod(a[2] * a[2]);
  const z2z2 = mod(b[2] * b[2]);
  const u1 = mod(a[0] * z2z2);
  const u2 = mod(b[0] * z1z1);
  const s1 = mod(a[1] * b[2] * z2z2);
  const s2 = mod(b[1] * a[2] * z1z1);
  if (u1 === u2) return s1 === s2 ? dbl(a) : [0n, 1n, 0n];
  const hh = mod(u2 - u1);
  const r = mod(s2 - s1);
  const h2 = mod(hh * hh);
  const h3 = mod(h2 * hh);
  const x3 = mod(r * r - h3 - 2n * u1 * h2);
  return [x3, mod(r * (u1 * h2 - x3) - s1 * h3), mod(hh * a[2] * b[2])];
}
function mul(k: bigint): [bigint, bigint] {
  let r: J = [0n, 1n, 0n];
  let q: J = [GX, GY, 1n];
  while (k > 0n) {
    if (k & 1n) r = add(r, q);
    q = dbl(q);
    k >>= 1n;
  }
  const zi = inv(r[2]);
  return [mod(r[0] * zi * zi), mod(r[1] * zi * zi * zi)];
}

const be = (n: bigint, len = 32): Buffer => Buffer.from(n.toString(16).padStart(len * 2, '0'), 'hex');
const num = (b: Uint8Array): bigint => BigInt('0x' + Buffer.from(b).toString('hex'));
const sha256 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();
const hash160 = (b: Uint8Array): Buffer => createHash('ripemd160').update(sha256(b)).digest();

export function pubCompressed(k: bigint): Buffer {
  const [x, y] = mul(k);
  return Buffer.concat([Buffer.from([y & 1n ? 3 : 2]), be(x)]);
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58check(payload: Uint8Array): string {
  const full = Buffer.concat([Buffer.from(payload), sha256(sha256(payload)).subarray(0, 4)]);
  let n = num(full);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of full) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}

/** BIP39: entropy -> words (checksum = first ENT/32 bits of SHA-256(entropy)). */
export function mnemonic(entropy: Uint8Array, wordlist: readonly string[]): string[] {
  const bits = [...entropy].map((b) => b.toString(2).padStart(8, '0')).join('') + [...sha256(entropy)].map((b) => b.toString(2).padStart(8, '0')).join('').slice(0, (entropy.length * 8) / 32);
  const out: string[] = [];
  for (let i = 0; i < bits.length; i += 11) out.push(wordlist[parseInt(bits.slice(i, i + 11), 2)]!);
  return out;
}

/** BIP39 seed: PBKDF2-HMAC-SHA512(NFKD(words), "mnemonic" + NFKD(passphrase), 2048, 64). */
export function seed(words: string, passphrase = ''): Buffer {
  return pbkdf2Sync(Buffer.from(words.normalize('NFKD'), 'utf8'), Buffer.from(('mnemonic' + passphrase).normalize('NFKD'), 'utf8'), 2048, 64, 'sha512');
}

export interface Node {
  k: bigint;
  c: Buffer;
  depth: number;
  parentFp: Buffer;
  index: number;
}

export function master(s: Uint8Array): Node {
  const I = createHmac('sha512', 'Bitcoin seed').update(s).digest();
  return { k: num(I.subarray(0, 32)), c: I.subarray(32), depth: 0, parentFp: Buffer.alloc(4), index: 0 };
}

export function child(p: Node, i: number): Node {
  const hardened = i >= 0x80000000;
  const data = hardened ? Buffer.concat([Buffer.alloc(1), be(p.k)]) : pubCompressed(p.k);
  const idx = Buffer.alloc(4);
  idx.writeUInt32BE(i >>> 0);
  const I = createHmac('sha512', p.c).update(Buffer.concat([data, idx])).digest();
  const il = num(I.subarray(0, 32));
  if (il >= N) throw new Error('invalid child (probability 2^-127)');
  const k = (il + p.k) % N;
  if (k === 0n) throw new Error('invalid child');
  return { k, c: I.subarray(32), depth: p.depth + 1, parentFp: hash160(pubCompressed(p.k)).subarray(0, 4), index: i >>> 0 };
}

export function derivePath(s: Uint8Array, path: string): Node {
  let n = master(s);
  for (const part of path.split('/').slice(1)) {
    const h = part.endsWith("'");
    n = child(n, Number.parseInt(h ? part.slice(0, -1) : part, 10) + (h ? 0x80000000 : 0));
  }
  return n;
}

function ser(n: Node, version: number, key: Buffer): string {
  const v = Buffer.alloc(4);
  v.writeUInt32BE(version);
  const idx = Buffer.alloc(4);
  idx.writeUInt32BE(n.index);
  return base58check(Buffer.concat([v, Buffer.from([n.depth]), n.parentFp, idx, n.c, key]));
}

/** Extended keys with given version bytes (Bitcoin: 0x0488ade4 / 0x0488b21e; Dogecoin: 0x02fac398 / 0x02facafd). */
export function xprv(n: Node, version = 0x0488ade4): string {
  return ser(n, version, Buffer.concat([Buffer.alloc(1), be(n.k)]));
}
export function xpub(n: Node, version = 0x0488b21e): string {
  return ser(n, version, pubCompressed(n.k));
}

/** Dogecoin main network P2PKH address (version byte 0x1e) of a node's compressed public key. */
export function dogeAddress(n: Node): string {
  return base58check(Buffer.concat([Buffer.from([0x1e]), hash160(pubCompressed(n.k))]));
}
