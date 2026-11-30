/** GitHub App webhooks: keep items and requests current between sweeps. */
import type { Env } from '../env';
import { clearItems, upsertItem } from '../items';
import { notifyItems, notifyRequest } from '../notify';
import { closingRefs, parseDecision, REQUEST_MARKER } from '../parse';
import { getRequest, importIssueRequest, nextState, requestByIssue, setRequestState, type Request } from '../requests';
import { labelItems, type SnapIssue } from '../rules';
import { syncRepo, type RepoInfo } from '../sweep';
import { hmacHex, safeEqual } from '../util';

export async function verifyGitHub(secret: string, body: string, signature: string | null) {
  if (!signature) return false;
  return safeEqual(`sha256=${await hmacHex(secret, body)}`, signature);
}

const labelsOf = (x: any): string[] => (x?.labels ?? []).map((l: any) => (typeof l === 'string' ? l : l.name));

function toSnapIssue(i: any, isPr: boolean): SnapIssue {
  return {
    number: i.number,
    title: i.title,
    body: i.body,
    url: i.html_url,
    labels: labelsOf(i),
    isPr,
    author: i.user?.login ?? '',
    authorIsBot: i.user?.type === 'Bot',
    createdAt: i.created_at,
    updatedAt: i.updated_at,
    draft: Boolean(i.draft),
  };
}

async function managed(env: Env, repo: string) {
  return env.DB.prepare('SELECT repo, onboarded FROM projects WHERE repo = ? AND archived = 0')
    .bind(repo)
    .first<{ repo: string; onboarded: number }>();
}

/** Re-derive the human:* items for one issue/PR from its current labels. */
async function refreshLabelItems(env: Env, repo: string, issue: SnapIssue, open: boolean, bodyOverride?: string) {
  const drafts = open ? labelItems(repo, bodyOverride ? { ...issue, body: bodyOverride } : issue) : [];
  const req =
    (await requestByIssue(env.DB, repo, issue.number)) ??
    (await env.DB.prepare('SELECT * FROM requests WHERE repo = ? AND pr_number = ?')
      .bind(repo, issue.number)
      .first<Request>());
  const fresh = [];
  for (const d of drafts) {
    const it = await upsertItem(env.DB, repo, d, req?.id);
    if (it) fresh.push(it);
  }
  await clearItems(env.DB, repo, new Set(drafts.map((d) => d.dedupe_key)), `${repo}#${issue.number}:`);
  await notifyItems(env, fresh);
  if (req) {
    if (fresh.some((i) => i.kind === 'decision'))
      await notifyRequest(env, req, 'question', fresh.find((i) => i.kind === 'decision')?.body ?? undefined);
    if (fresh.some((i) => i.kind === 'review')) {
      const r2 = await setRequestState(env, req, nextState(req.state, { kind: 'review_requested' }), 'human:review');
      await notifyRequest(env, r2, 'review');
    }
  }
}

async function onIssue(env: Env, repo: string, action: string, issue: any, sender: any) {
  const snap = toSnapIssue(issue, false);
  const open = issue.state === 'open';
  if (['opened', 'labeled', 'unlabeled', 'edited', 'closed', 'reopened'].includes(action))
    await refreshLabelItems(env, repo, snap, open);

  let req = await requestByIssue(env.DB, repo, issue.number);
  if (!req && snap.labels.includes('pmo:request') && !REQUEST_MARKER.test(issue.body ?? '')) {
    const id = await importIssueRequest(env, repo, {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      html_url: issue.html_url,
      labels: snap.labels,
      user: sender?.login ?? '',
    });
    req = id ? await getRequest(env.DB, id) : null;
  }
  if (!req) return;
  if (action === 'labeled' || action === 'unlabeled') {
    const size = snap.labels.find((l) => l === 'size:small' || l === 'size:large')?.slice(5) ?? req.size;
    if (snap.labels.includes('pmo:triaged'))
      await setRequestState(env, req, nextState(req.state, { kind: 'triaged' }), { size }, { size });
    else if (size !== req.size)
      await env.DB.prepare('UPDATE requests SET size = ? WHERE id = ?').bind(size, req.id).run();
  } else if (action === 'closed') {
    const st = nextState(req.state, {
      kind: 'issue_closed',
      completed: issue.state_reason === 'completed' && Boolean(req.pr_number),
    });
    const r2 = await setRequestState(env, req, st, { issue: 'closed', reason: issue.state_reason });
    if (st === 'shipped' && req.state !== 'shipped') await notifyRequest(env, r2, 'shipped');
  } else if (action === 'reopened') {
    await setRequestState(env, req, nextState(req.state, { kind: 'issue_reopened' }), 'issue reopened');
  }
}

async function onPullRequest(env: Env, repo: string, action: string, pr: any) {
  const snap = toSnapIssue(pr, true);
  if (['opened', 'labeled', 'unlabeled', 'edited', 'closed', 'reopened', 'ready_for_review'].includes(action))
    await refreshLabelItems(env, repo, snap, pr.state === 'open');

  const refs = closingRefs(`${pr.title}\n${pr.body ?? ''}`);
  const linked: Request[] = [];
  for (const n of refs) {
    const r = await requestByIssue(env.DB, repo, n);
    if (r) linked.push(r);
  }
  const byPr = await env.DB.prepare('SELECT * FROM requests WHERE repo = ? AND pr_number = ?')
    .bind(repo, pr.number)
    .all<Request>();
  for (const r of byPr.results) if (!linked.some((x) => x.id === r.id)) linked.push(r);

  for (const r of linked) {
    const patch = { pr_number: pr.number, pr_url: pr.html_url } as Partial<Request>;
    if (action === 'closed') {
      if (pr.merged) {
        const r2 = await setRequestState(env, r, nextState(r.state, { kind: 'pr_merged' }), { pr: pr.number }, patch);
        if (r.state !== 'shipped') await notifyRequest(env, r2, 'shipped', pr.title);
      } else
        await setRequestState(env, r, nextState(r.state, { kind: 'pr_closed_unmerged' }), {
          pr: pr.number,
          closed: true,
        });
    } else if (snap.labels.includes('human:review')) {
      await setRequestState(env, r, nextState(r.state, { kind: 'review_requested' }), { pr: pr.number }, patch);
    } else if (['opened', 'reopened', 'edited', 'ready_for_review', 'synchronize', 'labeled'].includes(action)) {
      await setRequestState(env, r, nextState(r.state, { kind: 'pr_opened' }), { pr: pr.number }, patch);
    }
  }
}

async function onIssueComment(env: Env, repo: string, issue: any, comment: any) {
  // A decision raised as a comment on an existing issue/PR (see the /escalate skill).
  if (!labelsOf(issue).includes('human:decision') || !/###\s*Options/i.test(comment.body ?? '')) return;
  if (!parseDecision(comment.body).options.length) return;
  await refreshLabelItems(
    env,
    repo,
    toSnapIssue(issue, Boolean(issue.pull_request)),
    issue.state === 'open',
    comment.body,
  );
}

export async function handleGitHubEvent(
  env: Env,
  event: string,
  payload: any,
  waitUntil: (p: Promise<unknown>) => void,
) {
  const repo: string | undefined = payload.repository?.full_name;

  if (event === 'installation' || event === 'installation_repositories') {
    const added: any[] = payload.repositories_added ?? payload.repositories ?? [];
    const instId = payload.installation?.id;
    if (instId && added.length) {
      const { installationClient } = await import('./app');
      waitUntil(
        (async () => {
          const gh = await installationClient(env, instId);
          for (const a of added) {
            const info = await gh.get<RepoInfo>(`/repos/${a.full_name}`);
            if (info.topics?.includes(env.PMO_TOPIC)) await syncRepo(env, info, instId);
          }
        })(),
      );
    }
    return { handled: event };
  }
  if (!repo) return { ignored: event };

  if (event === 'repository' && ['edited', 'created', 'publicized', 'privatized', 'renamed'].includes(payload.action)) {
    const info = payload.repository as RepoInfo;
    if (info.topics?.includes(env.PMO_TOPIC) && payload.installation?.id)
      waitUntil(syncRepo(env, info, payload.installation.id));
    else if (await managed(env, repo))
      await env.DB.prepare('UPDATE projects SET archived = 1 WHERE repo = ?').bind(repo).run();
    return { handled: 'repository' };
  }

  const project = await managed(env, repo);
  if (!project) {
    // A push that adds .pmo/project.yml, or a topic set before install: let the sweep pick it up.
    return { ignored: 'unmanaged repo' };
  }

  switch (event) {
    case 'issues':
      await onIssue(env, repo, payload.action, payload.issue, payload.sender);
      break;
    case 'pull_request':
      await onPullRequest(env, repo, payload.action, payload.pull_request);
      break;
    case 'issue_comment':
      if (payload.action === 'created') await onIssueComment(env, repo, payload.issue, payload.comment);
      break;
    case 'workflow_run':
    case 'push':
      if (
        (event === 'workflow_run' && payload.action === 'completed') ||
        (event === 'push' && payload.ref === `refs/heads/${payload.repository.default_branch}`)
      ) {
        if (payload.installation?.id)
          waitUntil(
            syncRepo(env, payload.repository as RepoInfo, payload.installation.id).then((fresh) =>
              notifyItems(env, fresh),
            ),
          );
      }
      break;
    default:
      return { ignored: event };
  }
  return { handled: event };
}
