/** One set of operations shared by the UI, REST API (CLI), MCP and Slack. */
import type { Actor, Env } from './env';
import { dispatchTask } from './dispatch';
import { answerItem, dismissItem, getItem, listInbox, options, snoozeItem, type AnswerInput, type Item } from './items';
import { notifyRequest } from './notify';
import { getProject, listProjects, resolveRepo } from './projects';
import { createProject, type NewProjectInput } from './provision';
import {
  cancelRequest,
  createRequest,
  getRequest,
  listRequests,
  reprioritize,
  requestEvents,
  reviseRequest,
  type CreateRequestInput,
  type Priority,
  type RequestType,
} from './requests';
import { guessProject } from './route';
import { latestUserSession, userToken, type Session } from './auth';

const dispatchFn = (env: Env) => async (repo: string, key: string, prompt: string) => {
  await dispatchTask(env, repo, key, 'guidance', prompt);
};

export function itemView(it: Item) {
  return {
    id: it.id,
    repo: it.repo,
    kind: it.kind,
    severity: it.severity,
    title: it.title,
    question: it.body,
    options: options(it),
    recommendation: it.recommendation,
    default: it.default_choice,
    deadline: it.deadline,
    url: it.url,
    request_id: it.request_id,
    status: it.status,
    created_at: it.created_at,
  };
}

export const svc = {
  projects: (env: Env) => listProjects(env.DB),
  async project(env: Env, ref: string) {
    const repo = await resolveRepo(env, ref);
    const [p, items, requests] = await Promise.all([
      getProject(env.DB, repo),
      listInbox(env.DB, { repo }),
      listRequests(env.DB, { repo, limit: 50 }),
    ]);
    return { project: p, inbox: items.map(itemView), requests };
  },
  async inbox(env: Env, ref?: string) {
    const repo = ref ? await resolveRepo(env, ref) : undefined;
    return (await listInbox(env.DB, { repo })).map(itemView);
  },
  async answer(env: Env, id: string, input: AnswerInput, actor: Actor) {
    return itemView(await answerItem(env, id, input, actor, dispatchFn(env)));
  },
  snooze: (env: Env, id: string, hours: number) => snoozeItem(env.DB, id, hours),
  dismiss: (env: Env, id: string, actor: Actor) => dismissItem(env.DB, id, actor),
  item: (env: Env, id: string) => getItem(env.DB, id),

  async request(env: Env, input: Omit<CreateRequestInput, 'repo'> & { project?: string }, actor: Actor) {
    let repo: string | undefined;
    if (input.project) repo = await resolveRepo(env, input.project);
    else {
      const guess = await guessProject(env, input.text);
      if (!guess || guess.confidence !== 'high')
        return {
          needs_project: true,
          suggestion: guess?.repo ?? null,
          message: guess ? `Did you mean ${guess.repo}? Re-send with project set.` : 'Which project? Set project.',
        };
      repo = guess.repo;
    }
    const r = await createRequest(env, { ...input, repo }, actor);
    await notifyRequest(env, r, 'created');
    return r;
  },
  async getRequest(env: Env, id: string) {
    const r = await getRequest(env.DB, id);
    if (!r) throw new Error(`No request ${id}`);
    const [events, questions] = await Promise.all([
      requestEvents(env.DB, id),
      env.DB.prepare(`SELECT * FROM items WHERE request_id = ? AND status = 'open'`).bind(id).all<Item>(),
    ]);
    return { ...r, events, open_questions: questions.results.map(itemView) };
  },
  async listRequests(env: Env, opts: { project?: string; state?: string; open?: boolean }) {
    const repo = opts.project ? await resolveRepo(env, opts.project) : undefined;
    return listRequests(env.DB, { repo, state: opts.state, open: opts.open });
  },
  async revise(env: Env, id: string, text: string, actor: Actor, attachments?: { name: string; url: string }[]) {
    const res = await reviseRequest(env, id, text, actor, attachments);
    await notifyRequest(env, res.request, res.mode === 'new-request' ? 'created' : 'revised', text);
    return res;
  },
  cancel: (env: Env, id: string, actor: Actor, reason?: string) => cancelRequest(env, id, actor, reason),
  reprioritize: (
    env: Env,
    id: string,
    opts: { priority?: Priority; position?: 'top' | 'bottom' | number },
    actor: Actor,
  ) => reprioritize(env, id, opts, actor),

  async newProject(env: Env, input: NewProjectInput, actor: Actor, session?: Session | null) {
    const s = session?.user_token_enc ? session : await latestUserSession(env);
    if (!s)
      throw new Error(
        'Creating a repo needs your GitHub sign-in: open the project-hq UI and sign in once, then retry.',
      );
    return createProject(env, await userToken(env, s), input, actor);
  },
};

export type { RequestType, Priority };
