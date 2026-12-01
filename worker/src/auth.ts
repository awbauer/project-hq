import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Env } from './env';
import { now, safeEqual, seal, shortId, unseal } from './util';

export interface Session {
  id: string;
  login: string;
  user_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ctx = Context<{ Bindings: Env; Variables: any }>;

const COOKIE = 'pmo_session';
const SESSION_DAYS = 30;

export function allowedLogins(env: Env) {
  return (env.ALLOWED_GITHUB_LOGINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function currentSession(c: Ctx): Promise<Session | null> {
  if (c.env.DEV_LOGIN)
    return { id: 'dev', login: c.env.DEV_LOGIN, user_token_enc: null, refresh_token_enc: null, token_expires_at: null };
  const id = getCookie(c, COOKIE);
  if (!id) return null;
  return c.env.DB.prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > ?').bind(id, now()).first<Session>();
}

/** Bearer token for the CLI and MCP: acts as the first allowed login. */
export function bearerLogin(c: Ctx): string | null {
  const h = c.req.header('Authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token || !c.env.PMO_API_TOKEN || !safeEqual(token, c.env.PMO_API_TOKEN)) return null;
  return allowedLogins(c.env)[0] ?? 'owner';
}

export function loginUrl(env: Env, state: string, redirectUri: string) {
  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', env.GITHUB_CLIENT_ID ?? '');
  u.searchParams.set('state', state);
  u.searchParams.set('redirect_uri', redirectUri);
  return u.toString();
}

export async function startLogin(c: Ctx) {
  if (!c.env.GITHUB_CLIENT_ID)
    return c.text('GitHub sign-in is not configured (GITHUB_CLIENT_ID). Run `npm run setup`.', 500);
  const state = shortId('st', 16);
  setCookie(c, 'pmo_oauth_state', state, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 600 });
  return c.redirect(loginUrl(c.env, state, new URL('/auth/callback', c.req.url).toString()));
}

async function exchange(env: Env, params: Record<string, string>) {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, ...params }),
  });
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!data.access_token) throw new Error(`GitHub sign-in failed: ${data.error ?? res.status}`);
  return data;
}

export async function finishLogin(c: Ctx) {
  const { code, state } = c.req.query();
  if (!code || !state || state !== getCookie(c, 'pmo_oauth_state')) return c.text('Sign-in expired. Try again.', 400);
  deleteCookie(c, 'pmo_oauth_state', { path: '/' });
  const tok = await exchange(c.env, { code });
  const me = (await (
    await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${tok.access_token}`, 'User-Agent': 'project-hq' },
    })
  ).json()) as { login: string };
  const allowed = allowedLogins(c.env);
  if (!allowed.includes(me.login.toLowerCase())) return c.text(`@${me.login} is not in ALLOWED_GITHUB_LOGINS.`, 403);
  const secret = c.env.SESSION_SECRET;
  if (!secret) return c.text('SESSION_SECRET is not set.', 500);
  const id = shortId('s', 24);
  await c.env.DB.prepare(
    'INSERT INTO sessions (id, login, user_token_enc, refresh_token_enc, token_expires_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(
      id,
      me.login,
      await seal(secret, tok.access_token!),
      tok.refresh_token ? await seal(secret, tok.refresh_token) : null,
      tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null,
      new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(),
    )
    .run();
  // Remember where we live, for links in Slack.
  await c.env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('public_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(new URL(c.req.url).origin)
    .run();
  setCookie(c, COOKIE, id, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86_400 });
  return c.redirect('/');
}

export async function logout(c: Ctx) {
  const id = getCookie(c, COOKIE);
  if (id) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
  deleteCookie(c, COOKIE, { path: '/' });
  return c.redirect('/');
}

/** The signed-in user's GitHub token (for creating repos), refreshed when it has expired. */
export async function userToken(env: Env, s: Session): Promise<string> {
  if (!s.user_token_enc || !env.SESSION_SECRET) throw new Error('Sign in with GitHub to create repos.');
  const fresh = !s.token_expires_at || Date.parse(s.token_expires_at) - Date.now() > 5 * 60_000;
  if (fresh) return unseal(env.SESSION_SECRET, s.user_token_enc);
  if (!s.refresh_token_enc) throw new Error('GitHub token expired; sign in again.');
  const tok = await exchange(env, {
    grant_type: 'refresh_token',
    refresh_token: await unseal(env.SESSION_SECRET, s.refresh_token_enc),
  });
  await env.DB.prepare(
    'UPDATE sessions SET user_token_enc = ?, refresh_token_enc = ?, token_expires_at = ? WHERE id = ?',
  )
    .bind(
      await seal(env.SESSION_SECRET, tok.access_token!),
      tok.refresh_token ? await seal(env.SESSION_SECRET, tok.refresh_token) : s.refresh_token_enc,
      tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000).toISOString() : null,
      s.id,
    )
    .run();
  return tok.access_token!;
}

/** The most recent session with a GitHub token, for creating repos from the CLI/MCP/Slack. */
export async function latestUserSession(env: Env) {
  return env.DB.prepare(
    `SELECT * FROM sessions WHERE user_token_enc IS NOT NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(now())
    .first<Session>();
}
