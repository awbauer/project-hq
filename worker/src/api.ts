/** REST API for the CLI and integrations. Auth: `Authorization: Bearer $PMO_API_TOKEN`, or a UI session. */
import { Hono } from 'hono';
import { bearerLogin, currentSession } from './auth';
import type { Actor, Env } from './env';
import { svc } from './service';
import { sweep } from './sweep';

type Vars = { actor: Actor };
export const api = new Hono<{ Bindings: Env; Variables: Vars }>();

api.use('*', async (c, next) => {
  const bearer = bearerLogin(c);
  if (bearer)
    c.set('actor', { login: bearer, via: (c.req.header('X-PMO-Client') as Actor['via']) === 'mcp' ? 'mcp' : 'cli' });
  else {
    const s = await currentSession(c);
    if (!s) return c.json({ error: 'Unauthorized. Use Authorization: Bearer <PMO_API_TOKEN>.' }, 401);
    c.set('actor', { login: s.login, via: 'ui' });
  }
  await next();
});

api.onError((e, c) => c.json({ error: e instanceof Error ? e.message : String(e) }, 400));

const body = async (c: any) => (await c.req.json().catch(() => ({}))) as Record<string, any>;

api.get('/projects', async (c) => c.json(await svc.projects(c.env)));
api.get('/projects/:owner/:name', async (c) =>
  c.json(await svc.project(c.env, `${c.req.param('owner')}/${c.req.param('name')}`)),
);
api.post('/projects', async (c) => {
  const b = await body(c);
  return c.json(
    await svc.newProject(
      c.env,
      { name: b.name, idea: b.idea, private: b.private ?? true, autonomy: b.autonomy },
      c.get('actor'),
    ),
    201,
  );
});

api.get('/inbox', async (c) => c.json(await svc.inbox(c.env, c.req.query('project'))));
api.post('/inbox/:id/answer', async (c) => {
  const b = await body(c);
  return c.json(await svc.answer(c.env, c.req.param('id'), { choice: b.choice, text: b.text }, c.get('actor')));
});
api.post('/inbox/:id/snooze', async (c) =>
  c.json({ until: await svc.snooze(c.env, c.req.param('id'), Number((await body(c)).hours ?? 24)) }),
);
api.post('/inbox/:id/dismiss', async (c) => {
  await svc.dismiss(c.env, c.req.param('id'), c.get('actor'));
  return c.json({ ok: true });
});

api.get('/requests', async (c) =>
  c.json(
    await svc.listRequests(c.env, {
      project: c.req.query('project'),
      state: c.req.query('state'),
      open: c.req.query('open') === '1',
    }),
  ),
);
api.post('/requests', async (c) => {
  const b = await body(c);
  const r = await svc.request(
    c.env,
    {
      project: b.project,
      text: b.text,
      type: b.type,
      priority: b.priority,
      title: b.title,
      attachments: b.attachments,
    },
    c.get('actor'),
  );
  return c.json(r, 'needs_project' in r ? 200 : 201);
});
api.get('/requests/:id', async (c) => c.json(await svc.getRequest(c.env, c.req.param('id'))));
api.post('/requests/:id/revise', async (c) => {
  const b = await body(c);
  return c.json(await svc.revise(c.env, c.req.param('id'), b.text, c.get('actor'), b.attachments));
});
api.post('/requests/:id/cancel', async (c) =>
  c.json(await svc.cancel(c.env, c.req.param('id'), c.get('actor'), (await body(c)).reason)),
);
api.post('/requests/:id/reprioritize', async (c) => {
  const b = await body(c);
  return c.json(
    await svc.reprioritize(c.env, c.req.param('id'), { priority: b.priority, position: b.position }, c.get('actor')),
  );
});

/** Upload an attachment (screenshot) for a request; returns a URL to embed. */
api.post('/attachments', async (c) => {
  const form = await c.req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) return c.json({ error: 'file is required' }, 400);
  if (file.size > 10 * 1024 * 1024) return c.json({ error: 'max 10 MB' }, 400);
  const key = `${crypto.randomUUID()}/${file.name.replace(/[^\w.\-]/g, '_')}`;
  await c.env.ATTACHMENTS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  return c.json({ name: file.name, url: `${new URL(c.req.url).origin}/files/${key}` }, 201);
});

api.post('/sweep', async (c) => c.json(await sweep(c.env)));
