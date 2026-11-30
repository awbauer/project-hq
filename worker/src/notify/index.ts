/**
 * Notifications. Blocking items go out immediately; everything else waits for the daily digest. Request milestones
 * (question asked, review needed, shipped) are posted as they happen, threaded per request when a Slack bot token is set.
 */
import type { Env } from '../env';
import type { Item } from '../items';
import { listInbox } from '../items';
import type { Request } from '../requests';
import { now, truncate } from '../util';
import { digestBlocks, itemBlocks, requestText } from './slack';

async function post(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) console.warn('notify failed', url.split('/')[2], res.status);
  return res;
}

async function baseUrl(env: Env) {
  return (await env.DB.prepare(`SELECT value FROM settings WHERE key='public_url'`).first<{ value: string }>())?.value;
}

export async function quietNow(env: Env, at = new Date()) {
  const v = (await env.DB.prepare(`SELECT value FROM settings WHERE key='quiet_hours_utc'`).first<{ value: string }>())
    ?.value;
  if (!v) return false;
  const [a, b] = v.split('-').map(Number);
  if (a == null || b == null || Number.isNaN(a) || Number.isNaN(b)) return false;
  const h = at.getUTCHours();
  return a <= b ? h >= a && h < b : h >= a || h < b;
}

async function slackPost(env: Env, payload: { text: string; blocks?: unknown[]; thread_ts?: string }) {
  if (env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) {
    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
      body: JSON.stringify({ channel: env.SLACK_CHANNEL, unfurl_links: false, ...payload }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; ts?: string };
    return data.ok ? (data.ts ?? null) : null;
  }
  if (env.SLACK_WEBHOOK_URL) await post(env.SLACK_WEBHOOK_URL, payload);
  return null;
}

async function fanout(env: Env, text: string, blocks?: unknown[]) {
  await slackPost(env, { text, blocks });
  if (env.DISCORD_WEBHOOK_URL) await post(env.DISCORD_WEBHOOK_URL, { content: truncate(text, 1900) });
  if (env.NOTIFY_WEBHOOK_URL) await post(env.NOTIFY_WEBHOOK_URL, { text, blocks });
}

export async function notifyItems(env: Env, items: Item[]) {
  const urgent = items.filter((i) => i.severity === 'blocking' && !i.notified_at);
  if (!urgent.length) return;
  const base = await baseUrl(env);
  for (const it of urgent) {
    await fanout(env, `Needs you: ${it.repo}: ${it.title}`, itemBlocks(it, base));
    await env.DB.prepare('UPDATE items SET notified_at = ? WHERE id = ?').bind(now(), it.id).run();
  }
}

export async function notifyRequest(
  env: Env,
  r: Request,
  event: 'question' | 'review' | 'shipped' | 'created' | 'revised',
  extra?: string,
) {
  const labels = {
    question: ':question: Agent has a question',
    review: ':eyes: Ready for your review',
    shipped: ':rocket: Shipped',
    created: ':inbox_tray: Request filed',
    revised: ':pencil2: Revision sent',
  };
  if (event !== 'shipped' && event !== 'created' && (await quietNow(env))) return;
  const text = requestText(r, labels[event]) + (extra ? `\n${truncate(extra, 800)}` : '');
  if (env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) {
    const ts = await slackPost(env, { text, thread_ts: r.slack_ts ?? undefined });
    if (ts && !r.slack_ts) await env.DB.prepare('UPDATE requests SET slack_ts = ? WHERE id = ?').bind(ts, r.id).run();
    if (env.DISCORD_WEBHOOK_URL && event !== 'created')
      await post(env.DISCORD_WEBHOOK_URL, { content: truncate(text, 1900) });
    return;
  }
  if (event === 'created' || event === 'revised') return; // without threads, only milestones are worth a ping
  await fanout(env, text);
}

export async function sendDigest(env: Env) {
  const items = await listInbox(env.DB);
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { results: shipped } = await env.DB.prepare(`SELECT * FROM requests WHERE state='shipped' AND shipped_at >= ?`)
    .bind(since)
    .all<Request>();
  const counts = await env.DB.prepare(
    `SELECT SUM(state IN ('received','triaged','building','review')) AS inflight, SUM(state='queued') AS queued FROM requests`,
  ).first<{ inflight: number | null; queued: number | null }>();
  if (!items.length && !shipped.length) return { sent: false };
  const base = await baseUrl(env);
  await fanout(
    env,
    `project-hq digest: ${items.length} item(s) need you, ${shipped.length} shipped`,
    digestBlocks(items, { shipped, inFlight: counts?.inflight ?? 0, queued: counts?.queued ?? 0 }, base),
  );
  return { sent: true, items: items.length, shipped: shipped.length };
}
