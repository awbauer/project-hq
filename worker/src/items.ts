import type { Actor, Env } from './env';
import { repoClient, type GitHub } from './github/app';
import type { ItemDraft } from './rules';
import { audit, now, shortId } from './util';

export interface Item {
  id: string;
  dedupe_key: string;
  repo: string;
  kind: 'decision' | 'action' | 'review' | 'alert';
  severity: 'blocking' | 'soon' | 'fyi';
  source: 'label' | 'rule';
  title: string;
  body: string | null;
  url: string | null;
  number: number | null;
  options_json: string | null;
  recommendation: string | null;
  default_choice: string | null;
  deadline: string | null;
  request_id: string | null;
  status: 'open' | 'snoozed' | 'resolved' | 'dismissed';
  snoozed_until: string | null;
  resolution: string | null;
  notified_at: string | null;
  created_at: string;
  updated_at: string;
}

export function options(item: Item): { key: string; label: string }[] {
  if (item.options_json) return JSON.parse(item.options_json);
  if (item.kind === 'review')
    return [
      { key: 'approve', label: 'Approve: the agent merges' },
      { key: 'changes', label: 'Request changes (say what)' },
    ];
  if (item.kind === 'action') return [{ key: 'done', label: 'Done' }];
  return [];
}

const SEV_RANK = `CASE severity WHEN 'blocking' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END`;

export async function listInbox(db: D1Database, opts: { repo?: string; includeFyi?: boolean } = {}) {
  // Wake snoozed items whose time has come.
  await db
    .prepare(`UPDATE items SET status='open', snoozed_until=NULL WHERE status='snoozed' AND snoozed_until <= ?`)
    .bind(now())
    .run();
  const where = ['status = ?'];
  const args: unknown[] = ['open'];
  if (opts.repo) {
    where.push('repo = ?');
    args.push(opts.repo);
  }
  if (opts.includeFyi === false) where.push(`severity != 'fyi'`);
  const { results } = await db
    .prepare(
      `SELECT * FROM items WHERE ${where.join(' AND ')} ORDER BY ${SEV_RANK}, deadline IS NULL, deadline, created_at`,
    )
    .bind(...args)
    .all<Item>();
  return results;
}

export async function getItem(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<Item>();
}

/** Insert or refresh one item. Returns the item if it is newly open (so the caller can notify). */
export async function upsertItem(
  db: D1Database,
  repo: string,
  d: ItemDraft,
  requestId?: string | null,
): Promise<Item | null> {
  const existing = await db.prepare('SELECT * FROM items WHERE dedupe_key = ?').bind(d.dedupe_key).first<Item>();
  const fields = {
    kind: d.kind,
    severity: d.severity,
    source: d.source,
    title: d.title,
    body: d.body ?? null,
    url: d.url ?? null,
    number: d.number ?? null,
    options_json: d.options ? JSON.stringify(d.options) : null,
    recommendation: d.recommendation ?? null,
    default_choice: d.default_choice ?? null,
    deadline: d.deadline ?? null,
  };
  if (!existing) {
    const id = shortId('I');
    await db
      .prepare(
        `INSERT INTO items (id, dedupe_key, repo, kind, severity, source, title, body, url, number, options_json, recommendation, default_choice, deadline, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        d.dedupe_key,
        repo,
        fields.kind,
        fields.severity,
        fields.source,
        fields.title,
        fields.body,
        fields.url,
        fields.number,
        fields.options_json,
        fields.recommendation,
        fields.default_choice,
        fields.deadline,
        requestId ?? null,
      )
      .run();
    return getItem(db, id);
  }
  // A signal that had cleared and came back reopens; dismissed/snoozed stay as the human left them.
  const reopen = existing.status === 'resolved';
  await db
    .prepare(
      `UPDATE items SET kind=?, severity=?, source=?, title=?, body=?, url=?, number=?, options_json=?, recommendation=?, default_choice=?, deadline=?,
        request_id=COALESCE(?, request_id), status=?, resolution=?, resolved_at=?, notified_at=?, updated_at=? WHERE id=?`,
    )
    .bind(
      fields.kind,
      fields.severity,
      fields.source,
      fields.title,
      fields.body,
      fields.url,
      fields.number,
      fields.options_json,
      fields.recommendation,
      fields.default_choice,
      fields.deadline,
      requestId ?? null,
      reopen ? 'open' : existing.status,
      reopen ? null : existing.resolution,
      reopen ? null : ((existing as any).resolved_at ?? null),
      reopen ? null : existing.notified_at,
      now(),
      existing.id,
    )
    .run();
  return reopen ? getItem(db, existing.id) : null;
}

/** Mark items whose signal is gone as resolved. */
export async function clearItems(db: D1Database, repo: string, keepKeys: Set<string>, onlyKeyPrefix?: string) {
  const { results } = await db
    .prepare(`SELECT id, dedupe_key FROM items WHERE repo = ? AND status IN ('open','snoozed','dismissed')`)
    .bind(repo)
    .all<{ id: string; dedupe_key: string }>();
  const t = now();
  for (const row of results) {
    if (keepKeys.has(row.dedupe_key)) continue;
    if (onlyKeyPrefix && !row.dedupe_key.startsWith(onlyKeyPrefix)) continue;
    await db
      .prepare(
        `UPDATE items SET status='resolved', resolution=COALESCE(resolution,'cleared'), resolved_at=?, updated_at=? WHERE id=?`,
      )
      .bind(t, t, row.id)
      .run();
  }
}

/** Full reconcile for a repo after a sweep. Returns newly opened items. */
export async function reconcileItems(
  db: D1Database,
  repo: string,
  drafts: ItemDraft[],
  requestIdFor?: (n?: number) => string | null,
) {
  const fresh: Item[] = [];
  for (const d of drafts) {
    const it = await upsertItem(db, repo, d, requestIdFor?.(d.number));
    if (it) fresh.push(it);
  }
  await clearItems(db, repo, new Set(drafts.map((d) => d.dedupe_key)));
  return fresh;
}

async function setLabels(gh: GitHub, repo: string, n: number, add: string[], remove: string[]) {
  for (const l of remove) {
    try {
      await gh.delete(`/repos/${repo}/issues/${n}/labels/${encodeURIComponent(l)}`);
    } catch {
      /* label not present */
    }
  }
  if (add.length) await gh.post(`/repos/${repo}/issues/${n}/labels`, { labels: add });
}

export function decisionComment(item: Item, choice: string | undefined, text: string | undefined, actor: Actor) {
  const opt = options(item).find((o) => o.key.toLowerCase() === (choice ?? '').toLowerCase());
  const head =
    item.kind === 'decision'
      ? `**Decision:** ${opt ? `${opt.key}: ${opt.label}` : (choice ?? '')}`.trim()
      : item.kind === 'review'
        ? choice === 'approve'
          ? '**Approved** for merge.'
          : '**Changes requested.**'
        : item.kind === 'action'
          ? '**Done.**'
          : '**Guidance:**';
  const by =
    actor.via === 'system'
      ? 'Applied automatically (deadline passed, default option)'
      : `Answered by @${actor.login} via project-hq (${actor.via})`;
  return `@claude ${head}${text ? `\n\n${text.trim()}` : ''}\n\n<sub>${by}.</sub>`;
}

export interface AnswerInput {
  choice?: string;
  text?: string;
}

/** Answer an inbox item: write the answer back to GitHub and wake the agent. */
export async function answerItem(
  env: Env,
  id: string,
  input: AnswerInput,
  actor: Actor,
  dispatchFn?: (repo: string, key: string, prompt: string) => Promise<void>,
) {
  const item = await getItem(env.DB, id);
  if (!item) throw new Error(`No item ${id}`);
  if (item.status === 'resolved') throw new Error(`Item ${id} is already resolved`);
  const opts = options(item);
  if (item.kind === 'decision' && opts.length && !input.choice && !input.text)
    throw new Error('Pick an option or write an answer.');
  if (input.choice && opts.length && !opts.some((o) => o.key.toLowerCase() === input.choice!.toLowerCase()))
    throw new Error(`Unknown option "${input.choice}". Options: ${opts.map((o) => o.key).join(', ')}`);

  let resolution = input.choice ? `${input.choice}${input.text ? `: ${input.text}` : ''}` : (input.text ?? 'done');

  if (item.number != null && item.source === 'label') {
    const gh = await repoClient(env, item.repo);
    await gh.post(`/repos/${item.repo}/issues/${item.number}/comments`, {
      body: decisionComment(item, input.choice, input.text, actor),
    });
    // The @claude comment wakes the agent (issues and PRs alike); adding agent:ready too would start a second run.
    const label = `human:${item.kind}`;
    const add = item.kind === 'review' && input.choice === 'approve' ? ['pmo:approved'] : [];
    await setLabels(gh, item.repo, item.number, add, [label]);
  } else if (item.number != null && item.kind === 'review') {
    const gh = await repoClient(env, item.repo);
    await gh.post(`/repos/${item.repo}/issues/${item.number}/comments`, {
      body: decisionComment(item, input.choice, input.text, actor),
    });
    if (input.choice === 'approve') await setLabels(gh, item.repo, item.number, ['pmo:approved'], []);
  } else if (item.dedupe_key.endsWith(':stale')) {
    if (input.choice === 'B') {
      await env.DB.prepare(`UPDATE projects SET phase='parked' WHERE repo=?`).bind(item.repo).run();
      resolution = 'parked';
    } else if (dispatchFn) {
      await dispatchFn(
        item.repo,
        'resume',
        'The human wants this project to continue. Pick up the open pmo:request issues in priority order (agent:ready first) and keep going.',
      );
    }
  } else if (input.text && dispatchFn && item.kind === 'alert') {
    await dispatchFn(
      item.repo,
      `guidance:${item.dedupe_key}`,
      `The human sent guidance about "${item.title}" (${item.url ?? ''}):\n\n${input.text}\n\nAct on it and follow AGENTS.md.`,
    );
  }

  const t = now();
  await env.DB.prepare(`UPDATE items SET status='resolved', resolution=?, resolved_at=?, updated_at=? WHERE id=?`)
    .bind(resolution, t, t, id)
    .run();
  await audit(env.DB, 'item.answered', { id, kind: item.kind, resolution }, item.repo, `${actor.login}/${actor.via}`);
  return { ...item, status: 'resolved' as const, resolution };
}

export async function snoozeItem(db: D1Database, id: string, hours: number) {
  const until = new Date(Date.now() + hours * 3_600_000).toISOString();
  await db
    .prepare(`UPDATE items SET status='snoozed', snoozed_until=?, updated_at=? WHERE id=? AND status='open'`)
    .bind(until, now(), id)
    .run();
  return until;
}

export async function dismissItem(db: D1Database, id: string, actor: Actor) {
  await db
    .prepare(`UPDATE items SET status='dismissed', resolution='dismissed', updated_at=? WHERE id=?`)
    .bind(now(), id)
    .run();
  const item = await getItem(db, id);
  await audit(db, 'item.dismissed', { id }, item?.repo, `${actor.login}/${actor.via}`);
}

/** Decisions past their deadline with a default: apply the default. */
export async function applyDeadlineDefaults(env: Env, dispatchFn?: Parameters<typeof answerItem>[4]) {
  const today = now().slice(0, 10);
  const { results } = await env.DB.prepare(
    `SELECT * FROM items WHERE status IN ('open','snoozed') AND kind='decision' AND deadline IS NOT NULL AND deadline < ? AND default_choice IS NOT NULL AND severity != 'blocking'`,
  )
    .bind(today)
    .all<Item>();
  const applied: Item[] = [];
  for (const it of results) {
    try {
      applied.push(
        await answerItem(
          env,
          it.id,
          { choice: it.default_choice! },
          { login: 'project-hq', via: 'system' },
          dispatchFn,
        ),
      );
    } catch (e) {
      console.warn('default not applied', it.id, String(e));
    }
  }
  return applied;
}
