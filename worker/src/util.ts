export const now = () => new Date().toISOString();

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export function shortId(prefix: string, len = 6): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return `${prefix}-${Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')}`;
}

export function hoursSince(iso: string | null | undefined, at = Date.now()): number {
  if (!iso) return Infinity;
  return (at - Date.parse(iso)) / 3_600_000;
}

export const PRIORITY_RANK: Record<string, number> = { now: 0, next: 1, later: 2 };

export async function audit(db: D1Database, kind: string, detail: unknown, repo?: string | null, actor?: string) {
  await db
    .prepare('INSERT INTO events (repo, kind, detail, actor) VALUES (?, ?, ?, ?)')
    .bind(repo ?? null, kind, typeof detail === 'string' ? detail : JSON.stringify(detail), actor ?? null)
    .run();
}

export function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

const enc = new TextEncoder();
export function b64url(bytes: ArrayBuffer | Uint8Array | string): string {
  const u8 =
    typeof bytes === 'string' ? enc.encode(bytes) : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function unb64(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** AES-GCM with a key derived from SESSION_SECRET; used for GitHub user tokens at rest. */
async function aesKey(secret: string) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`pmo-token-key:${secret}`));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(plain));
  return `${b64url(iv)}.${b64url(ct)}`;
}
export async function unseal(secret: string, sealed: string): Promise<string> {
  const [iv, ct] = sealed.split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv!) }, await aesKey(secret), unb64(ct!));
  return new TextDecoder().decode(pt);
}
