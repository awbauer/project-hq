import type { Env } from './env';

export interface ProjectRow {
  repo: string;
  name: string;
  description: string | null;
  html_url: string | null;
  private: number;
  autonomy: string;
  phase: string | null;
  stack: string | null;
  deploy_url: string | null;
  wip_limit: number;
  onboarded: number;
  health: string | null;
  computed_health: string | null;
  summary: string | null;
  next: string | null;
  status_updated: string | null;
  pushed_at: string | null;
  ci_state: string | null;
  open_prs: number;
  open_issues: number;
  synced_at: string | null;
  open_items: number;
  blocking_items: number;
  active_requests: number;
  queued_requests: number;
}

const SELECT = `SELECT p.*,
  (SELECT COUNT(*) FROM items i WHERE i.repo = p.repo AND i.status = 'open') AS open_items,
  (SELECT COUNT(*) FROM items i WHERE i.repo = p.repo AND i.status = 'open' AND i.severity = 'blocking') AS blocking_items,
  (SELECT COUNT(*) FROM requests r WHERE r.repo = p.repo AND r.state IN ('received','triaged','building','review')) AS active_requests,
  (SELECT COUNT(*) FROM requests r WHERE r.repo = p.repo AND r.state = 'queued') AS queued_requests
  FROM projects p`;

export async function listProjects(db: D1Database, includeArchived = false) {
  const { results } = await db
    .prepare(
      `${SELECT} ${includeArchived ? '' : 'WHERE p.archived = 0'} ORDER BY blocking_items DESC, open_items DESC, p.pushed_at DESC`,
    )
    .all<ProjectRow>();
  return results;
}

export async function getProject(db: D1Database, repo: string) {
  return db.prepare(`${SELECT} WHERE p.repo = ?`).bind(repo).first<ProjectRow>();
}

/** Accept "owner/name" or just "name" (if unique). */
export async function resolveRepo(env: Env, ref: string): Promise<string> {
  const r = ref
    .trim()
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\/$/, '');
  if (r.includes('/')) {
    const row = await env.DB.prepare('SELECT repo FROM projects WHERE lower(repo) = lower(?) AND archived = 0')
      .bind(r)
      .first<{ repo: string }>();
    if (row) return row.repo;
    throw new Error(`Unknown project ${r}.`);
  }
  const { results } = await env.DB.prepare('SELECT repo FROM projects WHERE lower(name) = lower(?) AND archived = 0')
    .bind(r)
    .all<{ repo: string }>();
  if (results.length === 1) return results[0]!.repo;
  if (results.length > 1) throw new Error(`"${r}" is ambiguous: ${results.map((x) => x.repo).join(', ')}`);
  throw new Error(
    `Unknown project "${r}". Known: ${(await listProjects(env.DB)).map((p) => p.name).join(', ') || 'none yet'}`,
  );
}

export function health(p: Pick<ProjectRow, 'computed_health' | 'health'>) {
  return p.computed_health ?? p.health ?? 'unknown';
}
