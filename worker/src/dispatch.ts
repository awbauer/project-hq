import type { Env } from './env';
import { repoClient } from './github/app';
import type { DispatchHistory } from './rules';
import { audit, shortId } from './util';

/** Send an agent task to a repo: a `pmo-task` repository_dispatch handled by the repo's pmo-agent workflow. */
export async function dispatchTask(env: Env, repo: string, key: string, kind: string, prompt: string) {
  const gh = await repoClient(env, repo);
  const id = shortId('D');
  const footer = `\n\n(project-hq task ${id}; key ${key}. Follow AGENTS.md. Escalate only via human:* labels.)`;
  await gh.post(`/repos/${repo}/dispatches`, {
    event_type: 'pmo-task',
    client_payload: { prompt: prompt + footer, kind, ref: key, id },
  });
  await env.DB.prepare('INSERT INTO dispatches (id, repo, key, kind, prompt) VALUES (?, ?, ?, ?, ?)')
    .bind(id, repo, key, kind, prompt)
    .run();
  await audit(env.DB, 'dispatch', { id, key, kind }, repo, 'project-hq');
  return id;
}

export async function dispatchesToday(db: D1Database, repo: string) {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM dispatches WHERE repo = ? AND created_at >= ?')
    .bind(repo, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Dispatch history per key over the last 7 days, for the rules engine. */
export async function dispatchHistory(db: D1Database, repo: string): Promise<(key: string) => DispatchHistory> {
  const since = new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
  const { results } = await db
    .prepare(
      'SELECT key, COUNT(*) AS n, MAX(created_at) AS last FROM dispatches WHERE repo = ? AND created_at >= ? GROUP BY key',
    )
    .bind(repo, since)
    .all<{ key: string; n: number; last: string }>();
  const map = new Map(results.map((r) => [r.key, { attempts: r.n, lastAt: r.last }]));
  return (key) => map.get(key) ?? { attempts: 0, lastAt: null };
}
