/**
 * Bringing an existing repo under project-hq: a PR with the .pmo/ files, agent workflows and issue templates
 * (never overwriting existing files), then, once merged, an agent task that folds the escalation protocol into the
 * repo's own AGENTS.md.
 */
import type { Env } from './env';
import { botLogin, repoClient } from './github/app';
import { commitFiles, ensureLabels, setActionsSecret, setActionsVariable } from './github/repo-files';
import { dispatchTask } from './dispatch';
import { renderTemplate } from './templates';
import { audit, now } from './util';

/** Guess autonomy from an existing charter: if it says to ask before merging or deploying, start gated. */
export function guessAutonomy(agentsMd: string | null): 'owner' | 'gated' {
  if (!agentsMd) return 'owner';
  const t = agentsMd.toLowerCase();
  const asks =
    /(ask (first|before)|explicit ok|need[s]? the owner'?s? (explicit )?ok|owner'?s? approval|ask the owner)/.test(t);
  const merges = /(merg|deploy)/.test(t);
  const owns = /(you own this repo|act as the repo'?s owner)/.test(t);
  return asks && merges && !owns ? 'gated' : 'owner';
}

async function getSetting(db: D1Database, key: string) {
  return (
    (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null
  );
}
async function putSetting(db: D1Database, key: string, value: string) {
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value)
    .run();
}

/** Step 1: open the onboarding PR (once). */
export async function maybeOnboard(env: Env, repo: string) {
  const key = `onboard-pr:${repo}`;
  if (await getSetting(env.DB, key)) return null;
  const gh = await repoClient(env, repo);
  const info = await gh.get(`/repos/${repo}`);
  const base = info.default_branch as string;
  const tree = await gh.get(`/repos/${repo}/git/trees/${encodeURIComponent(base)}?recursive=1`);
  const existing = new Set<string>((tree.tree ?? []).map((t: any) => t.path));
  const agentsMd = existing.has('AGENTS.md')
    ? await gh.file(repo, 'AGENTS.md')
    : existing.has('CLAUDE.md')
      ? await gh.file(repo, 'CLAUDE.md')
      : null;
  const autonomy = guessAutonomy(agentsMd);
  const files = renderTemplate(
    {
      PROJECT_NAME: info.name,
      IDEA: info.description ?? '(see README.md)',
      AUTONOMY: autonomy,
      DATE: now().slice(0, 10),
      REPO: repo,
    },
    (p) => existing.has(p) || (agentsMd != null && (p === 'AGENTS.md' || p === 'CLAUDE.md')),
  );
  const branch = 'pmo/onboarding';
  await ensureLabels(gh, repo);
  if (botLogin(env)) await setActionsVariable(gh, repo, 'PMO_BOT', botLogin(env)).catch(() => undefined);
  const secrets = await gh.get(`/repos/${repo}/actions/secrets`).catch(() => ({ secrets: [] }));
  const names = new Set((secrets.secrets ?? []).map((s: any) => s.name));
  if (!names.has('CLAUDE_CODE_OAUTH_TOKEN') && !names.has('ANTHROPIC_API_KEY') && env.CLAUDE_CODE_OAUTH_TOKEN)
    await setActionsSecret(gh, repo, 'CLAUDE_CODE_OAUTH_TOKEN', env.CLAUDE_CODE_OAUTH_TOKEN);

  await commitFiles(
    gh,
    repo,
    files,
    'chore: onboard to project-hq (.pmo, agent workflows, issue templates)',
    branch,
    base,
  );
  const pr = await gh.post(`/repos/${repo}/pulls`, {
    title: 'Onboard to project-hq',
    head: branch,
    base,
    body: [
      'This brings the repo under [project-hq](https://github.com/awbauer/project-hq): one inbox for what needs you; agents do the rest.',
      '',
      '**Adds** (existing files are left alone):',
      ...Object.keys(files)
        .sort()
        .map((p) => `- \`${p}\``),
      '',
      `**Autonomy:** \`${autonomy}\`${agentsMd ? ' (read from your existing AGENTS.md; change it in `.pmo/project.yml`)' : ''}.`,
      '',
      agentsMd
        ? 'After this merges, an agent opens a follow-up PR that adds the escalation protocol and request handling to your existing AGENTS.md, keeping your rules.'
        : 'This repo had no AGENTS.md, so the project-hq charter is added as-is.',
      '',
      'Needs: the [Claude GitHub App](https://github.com/apps/claude) on this repo, and a `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`) Actions secret.',
    ].join('\n'),
    maintainer_can_modify: true,
  });
  await gh.post(`/repos/${repo}/issues/${pr.number}/labels`, { labels: ['pmo:onboarding', 'human:review'] });
  await putSetting(env.DB, key, pr.html_url);
  await audit(env.DB, 'onboard.pr', { pr: pr.html_url, autonomy }, repo, 'project-hq');
  return pr.html_url as string;
}

/** Step 2 (after the onboarding PR merged): have the repo's agent merge the protocol into its own AGENTS.md. */
export async function maybeMergeCharter(env: Env, repo: string) {
  const key = `onboard-charter:${repo}`;
  if (await getSetting(env.DB, key)) return null;
  const gh = await repoClient(env, repo);
  const agents = await gh.file(repo, 'AGENTS.md');
  await putSetting(env.DB, key, now());
  if (agents && /project-hq/i.test(agents)) return null;
  return dispatchTask(
    env,
    repo,
    'onboard-charter',
    'onboarding',
    [
      'This repo was just onboarded to project-hq. Update AGENTS.md so it includes the project-hq operating model, **keeping every existing rule** (privacy, production gates, etc. take precedence):',
      '- the "How to ask the human (the escalation protocol)" section,',
      '- the "Requests" section,',
      '- the "Status" section,',
      '- the merge bar matching `autonomy` in .pmo/project.yml.',
      "Use the template text at https://github.com/awbauer/project-hq/blob/main/templates/project/AGENTS.md as the source and adapt it. Update .pmo/status.md from the repo's real state. Open one PR; if the repo is gated, label it human:review.",
    ].join('\n'),
  );
}
