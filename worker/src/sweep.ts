/** Reconcile: discover managed repos, read their state from GitHub, and recompute the inbox. */
import type { Env } from './env';
import { appClient, githubConfigured, installationClient, type GitHub } from './github/app';
import { dispatchHistory, dispatchTask, dispatchesToday } from './dispatch';
import { reconcileItems, type Item } from './items';
import { notifyItems } from './notify';
import { parseFrontmatter, parseProjectYml } from './parse';
import { importIssueRequest, promoteQueue } from './requests';
import { evaluate, type Snapshot, type SnapIssue, type SnapRun, type SnapAlert } from './rules';
import { maybeMergeCharter, maybeOnboard } from './onboard';
import { audit, now } from './util';

export interface RepoInfo {
  full_name: string;
  name: string;
  description: string | null;
  html_url: string;
  private: boolean;
  default_branch: string;
  pushed_at: string | null;
  topics?: string[];
  archived?: boolean;
}

export async function discover(env: Env): Promise<{ repo: RepoInfo; installationId: number }[]> {
  const app = await appClient(env);
  const installs = await app.all<{ id: number }>('/app/installations');
  const out: { repo: RepoInfo; installationId: number }[] = [];
  for (const inst of installs) {
    const gh = await installationClient(env, inst.id);
    const repos = await gh.all<RepoInfo>('/installation/repositories', 'repositories');
    for (const repo of repos)
      if (!repo.archived && repo.topics?.includes(env.PMO_TOPIC)) out.push({ repo, installationId: inst.id });
  }
  return out;
}

export async function snapshot(
  gh: GitHub,
  repo: RepoInfo,
  autonomy: 'owner' | 'gated',
  openRequests: number,
  statusMd: string | null,
): Promise<Snapshot> {
  const r = repo.full_name;
  const issuesRaw = await gh.all<any>(`/repos/${r}/issues?state=open`, undefined, 3);
  const issues: SnapIssue[] = issuesRaw.map((i) => ({
    number: i.number,
    title: i.title,
    body: i.body,
    url: i.html_url,
    labels: (i.labels ?? []).map((l: any) => (typeof l === 'string' ? l : l.name)),
    isPr: Boolean(i.pull_request),
    author: i.user?.login ?? '',
    authorIsBot: i.user?.type === 'Bot' || /\[bot\]$/.test(i.user?.login ?? ''),
    createdAt: i.created_at,
    updatedAt: i.updated_at,
    draft: Boolean(i.draft),
  }));
  // Decisions raised as a comment on an existing issue/PR: use that comment's sections.
  for (const i of issues) {
    if (!i.labels.includes('human:decision') || /###\s*Options/i.test(i.body ?? '')) continue;
    const comments = await gh.get(`/repos/${r}/issues/${i.number}/comments?per_page=50`).catch(() => []);
    const c = [...(comments as any[])].reverse().find((x) => /###\s*Options/i.test(x.body ?? ''));
    if (c) i.body = c.body;
  }
  let runs: SnapRun[] = [];
  try {
    const data = await gh.get(`/repos/${r}/actions/runs?branch=${encodeURIComponent(repo.default_branch)}&per_page=30`);
    runs = (data.workflow_runs ?? []).map((w: any) => ({
      workflow: (w.path ?? w.name ?? '').replace(/^\.github\/workflows\//, ''),
      conclusion: w.status === 'completed' ? w.conclusion : null,
      createdAt: w.created_at,
      url: w.html_url,
    }));
    // Agent runs triggered by issues/dispatches don't run "on" a branch; fetch them by workflow file.
    const agent = await gh.get(`/repos/${r}/actions/workflows/pmo-agent.yml/runs?per_page=3`).catch(() => null);
    for (const w of agent?.workflow_runs ?? [])
      runs.push({
        workflow: 'pmo-agent.yml',
        conclusion: w.status === 'completed' ? w.conclusion : null,
        createdAt: w.created_at,
        url: w.html_url,
      });
  } catch {
    /* Actions may be disabled */
  }
  let alerts: SnapAlert[] = [];
  try {
    const list = await gh.get(`/repos/${r}/dependabot/alerts?state=open&per_page=50`);
    alerts = (list ?? []).map((a: any) => ({
      number: a.number,
      severity: a.security_advisory?.severity ?? a.security_vulnerability?.severity ?? 'low',
      summary: a.security_advisory?.summary ?? a.dependency?.package?.name ?? 'alert',
      url: a.html_url,
    }));
  } catch {
    /* no permission or alerts disabled */
  }
  return {
    repo: r,
    autonomy,
    defaultBranch: repo.default_branch,
    pushedAt: repo.pushed_at,
    status: parseFrontmatter(statusMd),
    issues,
    runs,
    alerts,
    openRequests,
  };
}

/** Sync one repo. Returns newly opened inbox items. */
export async function syncRepo(env: Env, repo: RepoInfo, installationId: number): Promise<Item[]> {
  const gh = await installationClient(env, installationId);
  const r = repo.full_name;
  const [yml, statusMd] = await Promise.all([gh.file(r, '.pmo/project.yml'), gh.file(r, '.pmo/status.md')]);
  const cfg = parseProjectYml(yml);
  const status = parseFrontmatter(statusMd);
  const existing = await env.DB.prepare('SELECT phase FROM projects WHERE repo = ?')
    .bind(r)
    .first<{ phase: string | null }>();

  await env.DB.prepare(
    `INSERT INTO projects (repo, name, description, html_url, private, default_branch, installation_id, autonomy, phase, stack, deploy_url, wip_limit, daily_agent_runs, onboarded, health, summary, next, status_updated, pushed_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(repo) DO UPDATE SET name=excluded.name, description=excluded.description, html_url=excluded.html_url, private=excluded.private,
         default_branch=excluded.default_branch, installation_id=excluded.installation_id, autonomy=excluded.autonomy,
         phase=CASE WHEN projects.phase='parked' THEN 'parked' ELSE excluded.phase END,
         stack=excluded.stack, deploy_url=excluded.deploy_url, wip_limit=excluded.wip_limit, daily_agent_runs=excluded.daily_agent_runs,
         onboarded=excluded.onboarded, health=excluded.health, summary=excluded.summary, next=excluded.next, status_updated=excluded.status_updated,
         pushed_at=COALESCE(excluded.pushed_at, projects.pushed_at), synced_at=excluded.synced_at, archived=0`,
  )
    .bind(
      r,
      repo.name,
      repo.description,
      repo.html_url,
      repo.private ? 1 : 0,
      repo.default_branch,
      installationId,
      cfg?.autonomy ?? 'owner',
      status.phase ?? cfg?.phase ?? existing?.phase ?? null,
      cfg?.stack ?? null,
      cfg?.deploy ?? null,
      cfg?.wip_limit ?? 1,
      cfg?.daily_agent_runs ?? 10,
      cfg ? 1 : 0,
      status.health ?? null,
      status.summary ?? null,
      status.next ?? null,
      status.updated ?? null,
      repo.pushed_at,
      now(),
    )
    .run();

  if (!cfg) {
    await maybeOnboard(env, r);
    return [];
  }
  await maybeMergeCharter(env, r).catch((e) => console.warn('charter dispatch failed', r, String(e)));

  // Requests opened directly on GitHub.
  const openReq = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM requests WHERE repo = ? AND state NOT IN ('shipped','closed','cancelled')`,
  )
    .bind(r)
    .first<{ n: number }>();
  const snap = await snapshot(gh, repo, cfg.autonomy, openReq?.n ?? 0, statusMd);
  for (const i of snap.issues)
    if (!i.isPr && i.labels.includes('pmo:request'))
      await importIssueRequest(env, r, {
        number: i.number,
        title: i.title,
        body: i.body,
        html_url: i.url,
        labels: i.labels,
        user: i.author,
      });

  const history = await dispatchHistory(env.DB, r);
  const result = evaluate(snap, history);
  const prs = snap.issues.filter((i) => i.isPr).length;
  await env.DB.prepare(
    'UPDATE projects SET ci_state = ?, computed_health = ?, open_prs = ?, open_issues = ? WHERE repo = ?',
  )
    .bind(result.ciState, result.computedHealth, prs, snap.issues.length - prs, r)
    .run();

  const reqByIssue = new Map<number, string>();
  const { results: reqs } = await env.DB.prepare('SELECT id, issue_number, pr_number FROM requests WHERE repo = ?')
    .bind(r)
    .all<{ id: string; issue_number: number; pr_number: number | null }>();
  for (const q of reqs) {
    if (q.issue_number) reqByIssue.set(q.issue_number, q.id);
    if (q.pr_number) reqByIssue.set(q.pr_number, q.id);
  }
  const fresh = await reconcileItems(env.DB, r, result.items, (n) => (n != null ? (reqByIssue.get(n) ?? null) : null));

  const parked =
    (await env.DB.prepare('SELECT phase FROM projects WHERE repo = ?').bind(r).first<{ phase: string }>())?.phase ===
    'parked';
  if (!parked) {
    let used = await dispatchesToday(env.DB, r);
    for (const d of result.dispatches) {
      if (used >= cfg.daily_agent_runs) {
        await audit(env.DB, 'budget.exhausted', { skipped: d.key }, r);
        break;
      }
      await dispatchTask(env, r, d.key, d.kind, d.prompt);
      used++;
    }
    await promoteQueue(env, r);
  }
  return fresh;
}

export async function sweep(env: Env) {
  if (!githubConfigured(env)) return { repos: 0, newItems: 0, skipped: 'GitHub App not configured' };
  const found = await discover(env);
  const seen = new Set<string>();
  const fresh: Item[] = [];
  for (const { repo, installationId } of found) {
    seen.add(repo.full_name);
    try {
      fresh.push(...(await syncRepo(env, repo, installationId)));
    } catch (e) {
      console.error('sync failed', repo.full_name, String(e));
      await audit(env.DB, 'sync.error', String(e), repo.full_name);
    }
  }
  // Repos that lost the topic or the installation drop out of the portfolio (their history stays).
  const { results } = await env.DB.prepare('SELECT repo FROM projects WHERE archived = 0').all<{ repo: string }>();
  for (const p of results)
    if (!seen.has(p.repo)) await env.DB.prepare('UPDATE projects SET archived = 1 WHERE repo = ?').bind(p.repo).run();
  await notifyItems(env, fresh);
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('last_sweep', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(now())
    .run();
  return { repos: found.length, newItems: fresh.length };
}
