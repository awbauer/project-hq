/** New idea → new repo, fully set up for agents, with a kickoff request already running. */
import type { Actor, Env } from './env';
import { appClient, botLogin, GitHub, installationClient } from './github/app';
import { commitFiles, ensureLabels, setActionsSecret, setActionsVariable } from './github/repo-files';
import { createRequest } from './requests';
import { syncRepo, type RepoInfo } from './sweep';
import { kickoffIntent, renderTemplate } from './templates';
import { audit, now } from './util';

export interface NewProjectInput {
  name: string;
  idea: string;
  private?: boolean;
  autonomy?: 'owner' | 'gated';
}

export const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

export function kickoffPrompt(name: string) {
  return [
    `Kick off **${name}**. Read \`work/0001-kickoff/intent.md\` and AGENTS.md, then:`,
    '1. Choose the simplest stack that fits; prefer free tiers. If the idea needs something that costs money or new accounts, raise one batched human:decision with your recommendation.',
    '2. Write `work/0001-kickoff/spec.md` and `plan.md`.',
    '3. Scaffold the project, make CI (`.github/workflows/ci.yml`) run the real checks, and write a README with how to run it.',
    '4. Set `stack` (and `deploy` if any) in `.pmo/project.yml`, update `.pmo/status.md`.',
    '5. Open one PR with `Closes #<this issue>` and follow the merge bar.',
  ].join('\n');
}

export async function createProject(env: Env, userToken: string, input: NewProjectInput, actor: Actor) {
  const name = input.name.trim();
  if (!REPO_NAME.test(name)) throw new Error('Repo name may contain letters, digits, ".", "_" and "-".');
  if (!input.idea?.trim()) throw new Error('Describe the idea.');
  const autonomy = input.autonomy ?? 'owner';
  const user = new GitHub(userToken, env.GITHUB_API);
  const me = await user.get('/user');

  // 1. Create the repo as the signed-in user.
  const created = await user.post('/user/repos', {
    name,
    description: input.idea.trim().split('\n')[0]!.slice(0, 300),
    private: input.private ?? true,
    auto_init: true,
  });
  const repo: string = created.full_name;

  // 2. Make sure the App's installation covers it.
  const app = await appClient(env);
  const inst = await app.get(`/users/${me.login}/installation`);
  if (inst.repository_selection === 'selected')
    await user.put(`/user/installations/${inst.id}/repositories/${created.id}`);
  const gh = await installationClient(env, inst.id);

  // 3. Skeleton + kickoff intent, topic, labels, agent credentials.
  const date = now().slice(0, 10);
  const files = renderTemplate({
    PROJECT_NAME: name,
    IDEA: input.idea.trim(),
    AUTONOMY: autonomy,
    DATE: date,
    REPO: repo,
  });
  files['work/0001-kickoff/intent.md'] = kickoffIntent(name, input.idea, date);
  files['README.md'] =
    `# ${name}\n\n${input.idea.trim()}\n\n_Managed by [project-hq](https://github.com/awbauer/project-hq). Agents build this; see AGENTS.md._\n`;
  await commitFiles(
    gh,
    repo,
    files,
    'chore: project-hq skeleton (ADLC, agent workflows, kickoff intent)',
    created.default_branch,
    created.default_branch,
  );
  await gh.put(`/repos/${repo}/topics`, { names: [env.PMO_TOPIC] });
  await ensureLabels(gh, repo);
  if (botLogin(env)) await setActionsVariable(gh, repo, 'PMO_BOT', botLogin(env));
  if (env.CLAUDE_CODE_OAUTH_TOKEN)
    await setActionsSecret(gh, repo, 'CLAUDE_CODE_OAUTH_TOKEN', env.CLAUDE_CODE_OAUTH_TOKEN);
  else if (env.ANTHROPIC_API_KEY) await setActionsSecret(gh, repo, 'ANTHROPIC_API_KEY', env.ANTHROPIC_API_KEY);

  // 4. Register and start the kickoff as a tracked request.
  const info = await gh.get<RepoInfo>(`/repos/${repo}`);
  await syncRepo(env, info, inst.id);
  const request = await createRequest(
    env,
    { repo, text: kickoffPrompt(name), type: 'feature', priority: 'now', title: `Kickoff: ${name}` },
    actor,
  );
  await audit(
    env.DB,
    'project.created',
    { repo, private: input.private ?? true, autonomy },
    repo,
    `${actor.login}/${actor.via}`,
  );
  return { repo, url: created.html_url as string, request };
}
