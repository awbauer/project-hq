import type { Env } from '../env';
import { b64url, unb64 } from '../util';

/** DER length prefix. */
function derLen(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}
function der(tag: number, body: Uint8Array): Uint8Array {
  const len = derLen(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** GitHub App keys are PKCS#1 ("BEGIN RSA PRIVATE KEY"); WebCrypto wants PKCS#8. Accept either. */
export function pemToPkcs8(pem: string): Uint8Array {
  const body = unb64(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  if (!pem.includes('BEGIN RSA PRIVATE KEY')) return body;
  const rsaAlg = Uint8Array.of(
    0x30,
    0x0d,
    0x06,
    0x09,
    0x2a,
    0x86,
    0x48,
    0x86,
    0xf7,
    0x0d,
    0x01,
    0x01,
    0x01,
    0x05,
    0x00,
  );
  return der(0x30, concat(Uint8Array.of(0x02, 0x01, 0x00), rsaAlg, der(0x04, body)));
}

export async function appJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(privateKeyPem.replace(/\\n/g, '\n')),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 9 * 60, iss: appId }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(sig)}`;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
  ) {
    super(message);
  }
}

/** Minimal GitHub REST client. */
export class GitHub {
  constructor(
    private readonly token: string,
    private readonly base = 'https://api.github.com',
  ) {}

  async request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(path.startsWith('http') ? path : `${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'project-hq',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new GitHubError(`${method} ${path}: ${res.status} ${data?.message ?? text}`, res.status, path);
    return data as T;
  }
  get<T = any>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T = any>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body ?? {});
  }
  patch<T = any>(path: string, body: unknown) {
    return this.request<T>('PATCH', path, body);
  }
  put<T = any>(path: string, body?: unknown) {
    return this.request<T>('PUT', path, body ?? {});
  }
  delete<T = any>(path: string) {
    return this.request<T>('DELETE', path);
  }

  /** GET with ?per_page=100 pagination over an array response (or a {key: []} wrapper). */
  async all<T = any>(path: string, key?: string, maxPages = 10): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const data = await this.get(`${path}${sep}per_page=100&page=${page}`);
      const list: T[] = key ? data[key] : data;
      out.push(...list);
      if (list.length < 100) break;
    }
    return out;
  }

  /** File contents on the default branch, or null if missing. */
  async file(repo: string, path: string, ref?: string): Promise<string | null> {
    try {
      const data = await this.get(`/repos/${repo}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
      return new TextDecoder().decode(unb64(String(data.content).replace(/\n/g, '')));
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }
}

const tokenCache = new Map<number, { token: string; expires: number }>();

export function githubConfigured(env: Env) {
  return Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY);
}

export async function appClient(env: Env) {
  if (!githubConfigured(env)) throw new Error('GitHub App is not configured (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY).');
  return new GitHub(await appJwt(env.GITHUB_APP_ID!, env.GITHUB_APP_PRIVATE_KEY!), env.GITHUB_API);
}

export async function installationClient(env: Env, installationId: number) {
  const cached = tokenCache.get(installationId);
  if (cached && cached.expires - Date.now() > 5 * 60_000) return new GitHub(cached.token, env.GITHUB_API);
  const app = await appClient(env);
  const t = await app.post(`/app/installations/${installationId}/access_tokens`);
  tokenCache.set(installationId, { token: t.token, expires: Date.parse(t.expires_at) });
  return new GitHub(t.token, env.GITHUB_API);
}

/** Client for a managed repo, via its stored installation. */
export async function repoClient(env: Env, repo: string): Promise<GitHub> {
  const row = await env.DB.prepare('SELECT installation_id FROM projects WHERE repo = ?')
    .bind(repo)
    .first<{ installation_id: number | null }>();
  let id = row?.installation_id ?? null;
  if (!id) {
    const app = await appClient(env);
    id = (await app.get(`/repos/${repo}/installation`)).id as number;
  }
  return installationClient(env, id);
}

export function botLogin(env: Env) {
  return env.GITHUB_APP_SLUG ? `${env.GITHUB_APP_SLUG}[bot]` : '';
}
