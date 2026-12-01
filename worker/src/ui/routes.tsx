import { Hono, type Context } from 'hono';
import { currentSession, type Ctx, type Session } from '../auth';
import type { Actor, Env } from '../env';
import { getItem, listInbox, type Item } from '../items';
import { sendDigest } from '../notify';
import { getProject, listProjects } from '../projects';
import { getRequest, listRequests, requestEvents, type Priority, type Request, type RequestType } from '../requests';
import { svc } from '../service';
import { sweep } from '../sweep';
import { Layout } from './layout';
import { Inbox, NewProject, ProjectPage, Projects, RequestPage, RequestsPage, Settings } from './pages';

type Vars = { session: Session; actor: Actor };
export const ui = new Hono<{ Bindings: Env; Variables: Vars }>();

ui.use('*', async (c, next) => {
  const s = await currentSession(c);
  if (!s) return c.redirect('/auth/login');
  c.set('session', s);
  c.set('actor', { login: s.login, via: 'ui' });
  await next();
});

async function page(c: Context<{ Bindings: Env; Variables: Vars }>, title: string, nav: string, body: any) {
  const [inbox, projects] = await Promise.all([listInbox(c.env.DB), listProjects(c.env.DB)]);
  const flash = { ok: c.req.query('ok'), err: c.req.query('err') };
  return c.html(
    <Layout
      title={title}
      nav={nav}
      inboxCount={inbox.length}
      flash={flash}
      projects={projects.map((p) => ({ repo: p.repo, name: p.name }))}
    >
      {body}
    </Layout>,
  );
}

const back = (c: Context, to: string, msg: { ok?: string; err?: string }) => {
  const u = new URL(to, c.req.url);
  if (msg.ok) u.searchParams.set('ok', msg.ok);
  if (msg.err) u.searchParams.set('err', msg.err);
  return c.redirect(u.pathname + u.search + u.hash, 303);
};
const referer = (c: Context, fallback = '/') => {
  const r = c.req.header('Referer');
  try {
    const u = new URL(r ?? '');
    return u.origin === new URL(c.req.url).origin ? u.pathname : fallback;
  } catch {
    return fallback;
  }
};
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

ui.get('/', async (c) => {
  const items = await listInbox(c.env.DB);
  const week = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { results: shipped } = await c.env.DB.prepare(
    `SELECT * FROM requests WHERE state='shipped' AND shipped_at >= ? ORDER BY shipped_at DESC LIMIT 20`,
  )
    .bind(week)
    .all<Request>();
  const active = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM requests WHERE state IN ('received','triaged','building','review')`,
  ).first<{ n: number }>();
  return page(c, 'Inbox', 'inbox', <Inbox items={items} active={active?.n ?? 0} shipped={shipped} />);
});
ui.get('/projects', async (c) => page(c, 'Projects', 'projects', <Projects projects={await listProjects(c.env.DB)} />));
ui.get('/p/:owner/:name', async (c) => {
  const repo = `${c.req.param('owner')}/${c.req.param('name')}`;
  const p = await getProject(c.env.DB, repo);
  if (!p) return c.notFound();
  const [items, requests] = await Promise.all([
    listInbox(c.env.DB, { repo }),
    listRequests(c.env.DB, { repo, limit: 100 }),
  ]);
  return page(c, p.name, 'projects', <ProjectPage p={p} items={items} requests={requests} />);
});
ui.get('/requests', async (c) => {
  const state = c.req.query('state') || undefined;
  return page(
    c,
    'Requests',
    'requests',
    <RequestsPage requests={await listRequests(c.env.DB, { state })} state={state} />,
  );
});
ui.get('/r/:id', async (c) => {
  const r = await getRequest(c.env.DB, c.req.param('id'));
  if (!r) return c.notFound();
  const [events, q] = await Promise.all([
    requestEvents(c.env.DB, r.id),
    c.env.DB.prepare(`SELECT * FROM items WHERE request_id = ? AND status = 'open'`).bind(r.id).all<Item>(),
  ]);
  return page(c, r.title, 'requests', <RequestPage r={r} events={events} questions={q.results} />);
});
ui.get('/item/:id', async (c) => {
  const it = await getItem(c.env.DB, c.req.param('id'));
  if (!it) return c.notFound();
  return c.redirect(it.request_id ? `/r/${it.request_id}#${it.id}` : `/#${it.id}`);
});
ui.get('/new', async (c) => page(c, 'New idea', 'new', <NewProject />));
ui.get('/settings', async (c) => {
  const e = c.env;
  const get = async (k: string) =>
    (await e.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(k).first<{ value: string }>())?.value ?? null;
  const checks: [string, boolean, string][] = [
    ['GitHub App', Boolean(e.GITHUB_APP_ID && e.GITHUB_APP_PRIVATE_KEY), 'GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY'],
    ['GitHub webhooks', Boolean(e.GITHUB_WEBHOOK_SECRET), 'GITHUB_WEBHOOK_SECRET; webhook URL /webhooks/github'],
    ['GitHub sign-in', Boolean(e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET), 'GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET'],
    ['CLI / MCP token', Boolean(e.PMO_API_TOKEN), 'PMO_API_TOKEN'],
    [
      'Agent credentials for new repos',
      Boolean(e.CLAUDE_CODE_OAUTH_TOKEN || e.ANTHROPIC_API_KEY),
      'CLAUDE_CODE_OAUTH_TOKEN (claude setup-token) or ANTHROPIC_API_KEY',
    ],
    [
      'Slack',
      Boolean(e.SLACK_WEBHOOK_URL || (e.SLACK_BOT_TOKEN && e.SLACK_CHANNEL)),
      'SLACK_WEBHOOK_URL, or SLACK_BOT_TOKEN + SLACK_CHANNEL for threads',
    ],
    ['Slack commands & buttons', Boolean(e.SLACK_SIGNING_SECRET), 'SLACK_SIGNING_SECRET'],
    [
      'Discord / webhook',
      Boolean(e.DISCORD_WEBHOOK_URL || e.NOTIFY_WEBHOOK_URL),
      'DISCORD_WEBHOOK_URL, NOTIFY_WEBHOOK_URL',
    ],
    ['LLM routing & summaries', Boolean(e.ANTHROPIC_API_KEY), 'ANTHROPIC_API_KEY (optional)'],
  ];
  return page(
    c,
    'Settings',
    'settings',
    <Settings
      checks={checks}
      quiet={(await get('quiet_hours_utc')) ?? ''}
      lastSweep={await get('last_sweep')}
      origin={new URL(c.req.url).origin}
    />,
  );
});

// ---- actions ----

async function uploadFrom(c: Ctx, form: FormData) {
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return [];
  if (file.size > 10 * 1024 * 1024) throw new Error('Attachments are limited to 10 MB.');
  const key = `${crypto.randomUUID()}/${file.name.replace(/[^\w.\-]/g, '_')}`;
  await c.env.ATTACHMENTS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  return [{ name: file.name, url: `${new URL(c.req.url).origin}/files/${key}` }];
}

ui.post('/ui/items/:id/answer', async (c) => {
  const f = await c.req.formData();
  try {
    const it = await svc.answer(
      c.env,
      c.req.param('id'),
      { choice: (f.get('choice') as string) || undefined, text: (f.get('text') as string)?.trim() || undefined },
      c.get('actor'),
    );
    return back(c, referer(c), { ok: `Answered on ${it.repo}. The agent is resuming.` });
  } catch (e) {
    return back(c, referer(c), { err: errMsg(e) });
  }
});
ui.post('/ui/items/:id/snooze', async (c) => {
  await svc.snooze(c.env, c.req.param('id'), 24);
  return back(c, referer(c), { ok: 'Snoozed for a day.' });
});
ui.post('/ui/items/:id/dismiss', async (c) => {
  await svc.dismiss(c.env, c.req.param('id'), c.get('actor'));
  return back(c, referer(c), { ok: 'Dismissed.' });
});
ui.post('/ui/requests', async (c) => {
  const f = await c.req.formData();
  try {
    const r = await svc.request(
      c.env,
      {
        project: f.get('project') as string,
        text: f.get('text') as string,
        type: (f.get('type') as RequestType) || undefined,
        priority: (f.get('priority') as Priority) || undefined,
        attachments: await uploadFrom(c, f),
      },
      c.get('actor'),
    );
    if ('needs_project' in r) return back(c, referer(c), { err: r.message });
    return back(c, `/r/${r.id}`, {
      ok: r.state === 'queued' ? 'Queued: the agent is busy with another request.' : 'Sent. The agent is triaging it.',
    });
  } catch (e) {
    return back(c, referer(c), { err: errMsg(e) });
  }
});
ui.post('/ui/requests/:id/revise', async (c) => {
  const f = await c.req.formData();
  try {
    const res = await svc.revise(
      c.env,
      c.req.param('id'),
      f.get('text') as string,
      c.get('actor'),
      await uploadFrom(c, f),
    );
    return back(c, `/r/${res.request.id}`, {
      ok: res.mode === 'new-request' ? 'Opened a linked revision request.' : 'Sent to the agent.',
    });
  } catch (e) {
    return back(c, referer(c), { err: errMsg(e) });
  }
});
ui.post('/ui/requests/:id/reprioritize', async (c) => {
  const f = await c.req.formData();
  try {
    await svc.reprioritize(
      c.env,
      c.req.param('id'),
      { priority: (f.get('priority') as Priority) || undefined, position: (f.get('position') as 'top') || undefined },
      c.get('actor'),
    );
    return back(c, referer(c), { ok: 'Updated.' });
  } catch (e) {
    return back(c, referer(c), { err: errMsg(e) });
  }
});
ui.post('/ui/requests/:id/cancel', async (c) => {
  try {
    await svc.cancel(c.env, c.req.param('id'), c.get('actor'));
    return back(c, referer(c), { ok: 'Cancelled.' });
  } catch (e) {
    return back(c, referer(c), { err: errMsg(e) });
  }
});
ui.post('/ui/projects', async (c) => {
  const f = await c.req.formData();
  try {
    const r = await svc.newProject(
      c.env,
      {
        name: f.get('name') as string,
        idea: f.get('idea') as string,
        private: f.get('private') === '1',
        autonomy: (f.get('autonomy') as 'owner' | 'gated') || 'owner',
      },
      c.get('actor'),
      c.get('session'),
    );
    return back(c, `/p/${r.repo}`, { ok: `Created ${r.repo}. The kickoff agent is starting.` });
  } catch (e) {
    return back(c, '/new', { err: errMsg(e) });
  }
});
ui.post('/ui/sweep', async (c) => {
  try {
    const r = await sweep(c.env);
    return back(c, '/settings', {
      ok: `Swept ${r.repos} repos, ${r.newItems} new items.${'skipped' in r && r.skipped ? ` (${r.skipped})` : ''}`,
    });
  } catch (e) {
    return back(c, '/settings', { err: errMsg(e) });
  }
});
ui.post('/ui/digest', async (c) => {
  const r = await sendDigest(c.env);
  return back(c, '/settings', { ok: r.sent ? 'Digest sent.' : 'Nothing to send.' });
});
ui.post('/ui/settings', async (c) => {
  const f = await c.req.formData();
  const v = ((f.get('quiet_hours_utc') as string) ?? '').trim();
  if (v && !/^\d{1,2}-\d{1,2}$/.test(v)) return back(c, '/settings', { err: 'Quiet hours look like 22-7.' });
  await c.env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('quiet_hours_utc', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(v)
    .run();
  return back(c, '/settings', { ok: 'Saved.' });
});
