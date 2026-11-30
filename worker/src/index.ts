import { Hono } from 'hono';
import { api } from './api';
import { finishLogin, logout, startLogin } from './auth';
import type { Env } from './env';
import { handleGitHubEvent, verifyGitHub } from './github/webhooks';
import { applyDeadlineDefaults } from './items';
import { handleMcp } from './mcp';
import { notifyItems, sendDigest } from './notify';
import { dispatchTask } from './dispatch';
import { slackCommand, slackInteraction } from './slack/commands';
import { sweep } from './sweep';
import { ui } from './ui/routes';

export const app = new Hono<{ Bindings: Env }>();

app.get('/healthz', (c) => c.json({ ok: true }));
app.get('/auth/login', startLogin);
app.get('/auth/callback', finishLogin);
app.post('/auth/logout', logout);

app.post('/webhooks/github', async (c) => {
  const body = await c.req.text();
  if (
    !c.env.GITHUB_WEBHOOK_SECRET ||
    !(await verifyGitHub(c.env.GITHUB_WEBHOOK_SECRET, body, c.req.header('X-Hub-Signature-256') ?? null))
  )
    return c.text('bad signature', 401);
  const result = await handleGitHubEvent(c.env, c.req.header('X-GitHub-Event') ?? '', JSON.parse(body), (p) =>
    c.executionCtx.waitUntil(p),
  );
  return c.json(result);
});

app.post('/slack/commands', (c) => slackCommand(c.req.raw, c.env, c.executionCtx as ExecutionContext));
app.post('/slack/interactions', (c) => slackInteraction(c.req.raw, c.env, c.executionCtx as ExecutionContext));

// Attachments are embedded in GitHub issues, so they are served by unguessable URL without a session.
app.get('/files/*', async (c) => {
  const key = c.req.path.slice('/files/'.length);
  const obj = await c.env.ATTACHMENTS.get(decodeURIComponent(key));
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream',
      'Cache-Control': 'private, max-age=86400',
    },
  });
});

app.all('/mcp', (c) => handleMcp(c.req.raw, c.env, c.executionCtx as ExecutionContext));
app.all('/mcp/*', (c) => handleMcp(c.req.raw, c.env, c.executionCtx as ExecutionContext));
app.route('/api', api);
app.route('/', ui);

export async function scheduled(controller: ScheduledController, env: Env) {
  await sweep(env);
  const hour = new Date(controller.scheduledTime).getUTCHours();
  if (
    controller.cron === '0 13 * * *' ||
    (controller.cron.startsWith('0 ') && hour === Number(env.DIGEST_HOUR_UTC ?? 13))
  ) {
    const applied = await applyDeadlineDefaults(env, async (repo, key, prompt) => {
      await dispatchTask(env, repo, key, 'guidance', prompt);
    });
    if (applied.length) await notifyItems(env, []);
    await sendDigest(env);
  }
}

export default {
  fetch: app.fetch,
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) =>
    ctx.waitUntil(scheduled(controller, env)),
} satisfies ExportedHandler<Env>;
