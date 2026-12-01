/**
 * Requests: work the human asks for (features, changes, bugs, revisions, questions).
 *
 * Each request is a row here and an issue in the project repo. Agents work from the issue; GitHub webhooks move the
 * request through its states. A per-project WIP limit queues the rest in priority order.
 */
import type { Actor, Env } from './env';
import { repoClient } from './github/app';
import { audit, now, PRIORITY_RANK, shortId, truncate } from './util';

export const REQUEST_TYPES = ['feature', 'change', 'bug', 'revision', 'question'] as const;
export const PRIORITIES = ['now', 'next', 'later'] as const;
export const ACTIVE_STATES = ['received', 'triaged', 'building', 'review'] as const;
export const DONE_STATES = ['shipped', 'closed', 'cancelled'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type RequestState = 'queued' | (typeof ACTIVE_STATES)[number] | (typeof DONE_STATES)[number];

export interface Request {
  id: string;
  repo: string;
  type: RequestType;
  priority: Priority;
  state: RequestState;
  title: string;
  body: string;
  attachments_json: string | null;
  parent_id: string | null;
  size: string | null;
  issue_number: number | null;
  issue_url: string | null;
  pr_number: number | null;
  pr_url: string | null;
  ci_state: string | null;
  preview_url: string | null;
  position: number;
  source: string;
  created_by: string | null;
  slack_ts: string | null;
  created_at: string;
  updated_at: string;
  shipped_at: string | null;
}

export interface CreateRequestInput {
  repo: string;
  text: string;
  type?: RequestType;
  priority?: Priority;
  title?: string;
  attachments?: { name: string; url: string }[];
  parentId?: string;
}

export function deriveTitle(text: string) {
  const first = text
    .trim()
    .split('\n')[0]!
    .replace(/^[#>*\-\s]+/, '');
  return truncate(first, 80);
}

export function isActive(state: string) {
  return (ACTIVE_STATES as readonly string[]).includes(state);
}

/** Pure ordering for the queue: priority, then manual position, then age. */
export function queueOrder(
  a: Pick<Request, 'priority' | 'position' | 'created_at'>,
  b: Pick<Request, 'priority' | 'position' | 'created_at'>,
) {
  return (
    (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1) ||
    a.position - b.position ||
    a.created_at.localeCompare(b.created_at)
  );
}

/** Pure: which queued requests may start, given the active count and WIP limit. `now` priority may exceed WIP by one. */
export function pickToStart(queued: Request[], activeCount: number, wipLimit: number): Request[] {
  const sorted = [...queued].sort(queueOrder);
  const out: Request[] = [];
  let active = activeCount;
  for (const r of sorted) {
    const limit = r.priority === 'now' ? wipLimit + 1 : wipLimit;
    if (active >= limit) break;
    out.push(r);
    active++;
  }
  return out;
}

/** Pure: request state from what GitHub says about its issue and PR. Never moves backwards out of a done state. */
export function nextState(
  current: RequestState,
  ev:
    | { kind: 'triaged' }
    | { kind: 'pr_opened' }
    | { kind: 'review_requested' }
    | { kind: 'pr_merged' }
    | { kind: 'pr_closed_unmerged' }
    | { kind: 'issue_closed'; completed: boolean }
    | { kind: 'issue_reopened' },
): RequestState {
  const done = (DONE_STATES as readonly string[]).includes(current);
  switch (ev.kind) {
    case 'triaged':
      return current === 'received' || current === 'queued' ? 'triaged' : current;
    case 'pr_opened':
      return done ? current : 'building';
    case 'review_requested':
      return done ? current : 'review';
    case 'pr_merged':
      return current === 'cancelled' ? current : 'shipped';
    case 'pr_closed_unmerged':
      return done ? current : 'triaged';
    case 'issue_closed':
      return done ? current : ev.completed ? 'shipped' : 'closed';
    case 'issue_reopened':
      return 'received';
  }
}

export async function logRequest(db: D1Database, id: string, kind: string, detail?: unknown) {
  await db
    .prepare('INSERT INTO request_events (request_id, kind, detail) VALUES (?, ?, ?)')
    .bind(id, kind, detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail))
    .run();
}

export async function getRequest(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM requests WHERE id = ?').bind(id).first<Request>();
}

export async function requestByIssue(db: D1Database, repo: string, issue: number) {
  return db.prepare('SELECT * FROM requests WHERE repo = ? AND issue_number = ?').bind(repo, issue).first<Request>();
}

export async function listRequests(
  db: D1Database,
  opts: { repo?: string; state?: string; open?: boolean; limit?: number } = {},
) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.repo) {
    where.push('repo = ?');
    args.push(opts.repo);
  }
  if (opts.state) {
    where.push('state = ?');
    args.push(opts.state);
  } else if (opts.open) where.push(`state NOT IN ('shipped','closed','cancelled')`);
  const { results } = await db
    .prepare(
      `SELECT * FROM requests ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY CASE WHEN state IN ('shipped','closed','cancelled') THEN 1 ELSE 0 END,
                CASE priority WHEN 'now' THEN 0 WHEN 'next' THEN 1 ELSE 2 END, position, created_at DESC LIMIT ?`,
    )
    .bind(...args, opts.limit ?? 200)
    .all<Request>();
  return results;
}

export async function requestEvents(db: D1Database, id: string) {
  const { results } = await db
    .prepare('SELECT kind, detail, at FROM request_events WHERE request_id = ? ORDER BY id')
    .bind(id)
    .all();
  return results as { kind: string; detail: string | null; at: string }[];
}

async function activeCount(db: D1Database, repo: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM requests WHERE repo = ? AND state IN ('received','triaged','building','review')`,
    )
    .bind(repo)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function wipLimit(db: D1Database, repo: string) {
  const row = await db
    .prepare('SELECT wip_limit, phase FROM projects WHERE repo = ?')
    .bind(repo)
    .first<{ wip_limit: number; phase: string | null }>();
  if (!row) throw new Error(`Unknown project ${repo}. Is it tagged pmo-managed and installed?`);
  return row.wip_limit || 1;
}

function issueBody(
  r: { id: string; type: string; priority: string; body: string; parent_id?: string | null },
  actor: Actor,
  attachments: { name: string; url: string }[],
  parent?: Request | null,
) {
  const lines = [
    r.body.trim(),
    '',
    ...(attachments.length ? ['**Attachments**', ...attachments.map((a) => `- ![${a.name}](${a.url})`), ''] : []),
    ...(parent
      ? [
          `Revision of ${parent.id}${parent.issue_number ? ` (#${parent.issue_number})` : ''}${parent.pr_url ? `, shipped in ${parent.pr_url}` : ''}.`,
          '',
        ]
      : []),
    '---',
    `<sub>Request ${r.id} · ${r.type} · priority ${r.priority} · from @${actor.login} via ${actor.via} · tracked by project-hq. Triage first (add \`pmo:triaged\` + \`size:small|large\`), link the PR with \`Closes #N\`, and ask questions only via \`human:decision\`.</sub>`,
    `<!-- pmo-request:${r.id} -->`,
  ];
  return lines.join('\n');
}

/** Create a request: row + GitHub issue. Starts now if under the WIP limit, otherwise queues. */
export async function createRequest(env: Env, input: CreateRequestInput, actor: Actor): Promise<Request> {
  const text = input.text?.trim();
  if (!text) throw new Error('Request text is required.');
  const type = input.type ?? (input.parentId ? 'revision' : 'feature');
  const priority = input.priority ?? 'next';
  if (!REQUEST_TYPES.includes(type)) throw new Error(`type must be one of ${REQUEST_TYPES.join(', ')}`);
  if (!PRIORITIES.includes(priority)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}`);
  const limit = await wipLimit(env.DB, input.repo);
  const parent = input.parentId ? await getRequest(env.DB, input.parentId) : null;
  if (input.parentId && !parent) throw new Error(`No request ${input.parentId}`);

  const id = shortId('R');
  const title = input.title?.trim() || deriveTitle(text);
  const start = (await activeCount(env.DB, input.repo)) < (priority === 'now' ? limit + 1 : limit);
  const state: RequestState = start ? 'received' : 'queued';
  const attachments = input.attachments ?? [];

  const gh = await repoClient(env, input.repo);
  const issue = await gh.post(`/repos/${input.repo}/issues`, {
    title: `[request] ${title}`,
    body: issueBody({ id, type, priority, body: text, parent_id: parent?.id }, actor, attachments, parent),
    labels: ['pmo:request', `type:${type}`, `priority:${priority}`, start ? 'agent:ready' : 'pmo:queued'],
  });

  await env.DB.prepare(
    `INSERT INTO requests (id, repo, type, priority, state, title, body, attachments_json, parent_id, issue_number, issue_url, position, source, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      input.repo,
      type,
      priority,
      state,
      title,
      text,
      attachments.length ? JSON.stringify(attachments) : null,
      parent?.id ?? null,
      issue.number,
      issue.html_url,
      Date.now(),
      actor.via,
      actor.login,
    )
    .run();
  await logRequest(env.DB, id, 'created', { state, issue: issue.number, via: actor.via });
  await audit(env.DB, 'request.created', { id, issue: issue.number }, input.repo, `${actor.login}/${actor.via}`);
  return (await getRequest(env.DB, id))!;
}

/** Import an issue someone opened directly on GitHub with the pmo:request label. */
export async function importIssueRequest(
  env: Env,
  repo: string,
  issue: { number: number; title: string; body: string | null; html_url: string; labels: string[]; user: string },
) {
  if (await requestByIssue(env.DB, repo, issue.number)) return null;
  const typeLabel = issue.labels.find((l) => l.startsWith('type:'))?.slice(5) as RequestType | undefined;
  const prioLabel = issue.labels.find((l) => l.startsWith('priority:'))?.slice(9) as Priority | undefined;
  const id = shortId('R');
  const state: RequestState = issue.labels.includes('pmo:queued') ? 'queued' : 'received';
  await env.DB.prepare(
    `INSERT INTO requests (id, repo, type, priority, state, title, body, issue_number, issue_url, position, source, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'github', ?)`,
  )
    .bind(
      id,
      repo,
      REQUEST_TYPES.includes(typeLabel as RequestType) ? typeLabel : 'feature',
      PRIORITIES.includes(prioLabel as Priority) ? prioLabel : 'next',
      state,
      issue.title.replace(/^\[request\]\s*/i, ''),
      issue.body ?? '',
      issue.number,
      issue.html_url,
      Date.now(),
      issue.user,
    )
    .run();
  await logRequest(env.DB, id, 'imported', { issue: issue.number });
  return id;
}

export async function setRequestState(
  env: Env,
  r: Request,
  state: RequestState,
  detail?: unknown,
  patch: Partial<Request> = {},
) {
  const t = now();
  const sets = ['state = ?', 'updated_at = ?'];
  const args: unknown[] = [state, t];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k} = ?`);
    args.push(v);
  }
  if (state === 'shipped' && !r.shipped_at) {
    sets.push('shipped_at = ?');
    args.push(t);
  }
  await env.DB.prepare(`UPDATE requests SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...args, r.id)
    .run();
  if (state !== r.state) await logRequest(env.DB, r.id, `state:${state}`, detail);
  const updated = (await getRequest(env.DB, r.id))!;
  if ((DONE_STATES as readonly string[]).includes(state) && isActive(r.state)) await promoteQueue(env, r.repo);
  return updated;
}

/** Start queued requests while there is room under the WIP limit. */
export async function promoteQueue(env: Env, repo: string) {
  const limit = await wipLimit(env.DB, repo).catch(() => 1);
  const queued = await listRequests(env.DB, { repo, state: 'queued' });
  const start = pickToStart(queued, await activeCount(env.DB, repo), limit);
  if (!start.length) return [];
  const gh = await repoClient(env, repo);
  for (const r of start) {
    if (r.issue_number) {
      try {
        await gh.delete(`/repos/${repo}/issues/${r.issue_number}/labels/pmo%3Aqueued`);
      } catch {
        /* not present */
      }
      await gh.post(`/repos/${repo}/issues/${r.issue_number}/labels`, { labels: ['agent:ready'] });
    }
    await setRequestState(env, r, 'received', 'started from queue');
  }
  return start;
}

/** Ask for a change to a request. In flight: an @claude comment on its PR (or issue). Done: a child revision request. */
export async function reviseRequest(
  env: Env,
  id: string,
  text: string,
  actor: Actor,
  attachments: { name: string; url: string }[] = [],
) {
  const r = await getRequest(env.DB, id);
  if (!r) throw new Error(`No request ${id}`);
  if (!text.trim()) throw new Error('Revision text is required.');
  if ((DONE_STATES as readonly string[]).includes(r.state)) {
    const child = await createRequest(
      env,
      { repo: r.repo, text, type: 'revision', priority: r.priority, parentId: r.id, attachments },
      actor,
    );
    await logRequest(env.DB, r.id, 'revision-requested', { child: child.id });
    return { mode: 'new-request' as const, request: child };
  }
  const gh = await repoClient(env, r.repo);
  const target = r.pr_number ?? r.issue_number;
  if (!target) throw new Error('Request has no issue yet.');
  const pics = attachments.map((a) => `![${a.name}](${a.url})`).join('\n');
  await gh.post(`/repos/${r.repo}/issues/${target}/comments`, {
    body: `@claude **Revision requested** (${r.id}):\n\n${text.trim()}${pics ? `\n\n${pics}` : ''}\n\n${r.pr_number ? 'Push the change to this same PR.' : 'Fold this into the work for this request.'}\n\n<sub>From @${actor.login} via project-hq (${actor.via}).</sub>`,
  });
  await logRequest(env.DB, r.id, 'revised', {
    text: truncate(text, 500),
    on: r.pr_number ? `PR #${r.pr_number}` : `issue #${r.issue_number}`,
  });
  await audit(env.DB, 'request.revised', { id }, r.repo, `${actor.login}/${actor.via}`);
  return { mode: r.pr_number ? ('pr-comment' as const) : ('issue-comment' as const), request: r };
}

export async function cancelRequest(env: Env, id: string, actor: Actor, reason?: string) {
  const r = await getRequest(env.DB, id);
  if (!r) throw new Error(`No request ${id}`);
  if ((DONE_STATES as readonly string[]).includes(r.state)) return r;
  const gh = await repoClient(env, r.repo);
  if (r.issue_number) {
    await gh.post(`/repos/${r.repo}/issues/${r.issue_number}/comments`, {
      body: `@claude This request was **cancelled** by @${actor.login}${reason ? `: ${reason}` : ''}. Stop work on it${r.pr_number ? ` and close PR #${r.pr_number}` : ''}.`,
    });
    await gh.patch(`/repos/${r.repo}/issues/${r.issue_number}`, { state: 'closed', state_reason: 'not_planned' });
  }
  return setRequestState(env, r, 'cancelled', { by: actor.login, reason });
}

export async function reprioritize(
  env: Env,
  id: string,
  opts: { priority?: Priority; position?: 'top' | 'bottom' | number },
  actor: Actor,
) {
  const r = await getRequest(env.DB, id);
  if (!r) throw new Error(`No request ${id}`);
  const priority = opts.priority ?? r.priority;
  if (!PRIORITIES.includes(priority)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}`);
  let position = r.position;
  if (opts.position === 'top' || opts.position === 'bottom') {
    const row = await env.DB.prepare(
      `SELECT MIN(position) AS lo, MAX(position) AS hi FROM requests WHERE repo = ? AND state = 'queued'`,
    )
      .bind(r.repo)
      .first<{ lo: number | null; hi: number | null }>();
    position = opts.position === 'top' ? (row?.lo ?? 0) - 1 : (row?.hi ?? 0) + 1;
  } else if (typeof opts.position === 'number') position = opts.position;
  await env.DB.prepare('UPDATE requests SET priority = ?, position = ?, updated_at = ? WHERE id = ?')
    .bind(priority, position, now(), id)
    .run();
  if (priority !== r.priority && r.issue_number) {
    const gh = await repoClient(env, r.repo);
    try {
      await gh.delete(
        `/repos/${r.repo}/issues/${r.issue_number}/labels/${encodeURIComponent(`priority:${r.priority}`)}`,
      );
    } catch {
      /* not present */
    }
    await gh.post(`/repos/${r.repo}/issues/${r.issue_number}/labels`, { labels: [`priority:${priority}`] });
  }
  await logRequest(env.DB, id, 'reprioritized', { priority, position, by: actor.login });
  if (priority === 'now' && r.state === 'queued') await promoteQueue(env, r.repo);
  return (await getRequest(env.DB, id))!;
}
