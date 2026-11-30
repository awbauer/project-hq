/**
 * Slack: `/pmo` slash command, answer buttons on inbox messages, and the "Send to project" message shortcut.
 * Every request is verified with SLACK_SIGNING_SECRET. Slack wants an answer within 3 s, so GitHub work runs in
 * the background and the result goes to the response_url.
 */
import type { Actor, Env } from '../env';
import { listProjects } from '../projects';
import { svc } from '../service';
import { escape, verifySlack } from '../notify/slack';
import { shortId, truncate } from '../util';

const eph = (text: string, blocks?: unknown[]) =>
  Response.json({ response_type: 'ephemeral', text, ...(blocks ? { blocks } : {}) });

async function respond(url: string, text: string, replace = false) {
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response_type: 'ephemeral', replace_original: replace, text }),
  });
}

export function slackAllowed(env: Env, userId: string | null | undefined) {
  const list = (env.SLACK_ALLOWED_USER_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return !list.length || (userId != null && list.includes(userId));
}

const actorOf = (user: { username?: string; name?: string; user_name?: string } | undefined): Actor => ({
  login: user?.username ?? user?.name ?? user?.user_name ?? 'slack',
  via: 'slack',
});

export const HELP = [
  '*project-hq*',
  '`/pmo <project> <what you want>`: request a change (add `!now` or `!later` for priority, `bug:` / `question:` prefix for type)',
  '`/pmo revise <request-id> <what to change>`: revise a request',
  '`/pmo inbox`: what needs you',
  '`/pmo status`: all projects',
  '`/pmo new <repo-name> <idea>`: start a new project',
].join('\n');

/** Pure parse of `/pmo` text. */
export function parseCommand(text: string) {
  const t = text.trim();
  if (!t || t === 'help') return { cmd: 'help' as const };
  if (t === 'inbox') return { cmd: 'inbox' as const };
  if (t === 'status') return { cmd: 'status' as const };
  let m = t.match(/^new\s+(\S+)\s+([\s\S]+)$/);
  if (m) return { cmd: 'new' as const, name: m[1]!, idea: m[2]! };
  m = t.match(/^revise\s+(R-[a-z0-9]+)\s+([\s\S]+)$/i);
  if (m) return { cmd: 'revise' as const, id: m[1]!, text: m[2]! };
  m = t.match(/^(\S+)\s+([\s\S]+)$/);
  if (!m) return { cmd: 'help' as const };
  let body = m[2]!;
  let priority: 'now' | 'next' | 'later' | undefined;
  body = body.replace(/(^|\s)!(now|later)\b/i, (_, s, p) => {
    priority = p.toLowerCase();
    return s;
  });
  let type: 'feature' | 'change' | 'bug' | 'revision' | 'question' | undefined;
  const tm = body.match(/^\s*(bug|feature|change|question|revision):\s*/i);
  if (tm) {
    type = tm[1]!.toLowerCase() as typeof type;
    body = body.slice(tm[0].length);
  }
  return { cmd: 'request' as const, project: m[1]!, text: body.trim(), priority, type };
}

export async function slackCommand(req: Request, env: Env, ctx: ExecutionContext) {
  const raw = await req.text();
  if (
    !env.SLACK_SIGNING_SECRET ||
    !(await verifySlack(
      env.SLACK_SIGNING_SECRET,
      req.headers.get('X-Slack-Request-Timestamp'),
      raw,
      req.headers.get('X-Slack-Signature'),
    ))
  )
    return new Response('bad signature', { status: 401 });
  const f = new URLSearchParams(raw);
  if (!slackAllowed(env, f.get('user_id'))) return eph('You are not allowed to use project-hq here.');
  const actor = actorOf({ user_name: f.get('user_name') ?? undefined });
  const responseUrl = f.get('response_url')!;
  const p = parseCommand(f.get('text') ?? '');
  const bg = (fn: () => Promise<string>) => {
    ctx.waitUntil(
      fn().then(
        (t) => respond(responseUrl, t),
        (e) => respond(responseUrl, `:warning: ${e instanceof Error ? e.message : e}`),
      ),
    );
  };

  switch (p.cmd) {
    case 'help':
      return eph(HELP);
    case 'inbox': {
      const items = await svc.inbox(env);
      if (!items.length) return eph(':white_check_mark: Nothing needs you.');
      return eph(
        `${items.length} item(s) need you`,
        items.slice(0, 10).map((i) => ({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*${i.kind}* · \`${i.repo}\` · ${i.url ? `<${i.url}|${escape(i.title)}>` : escape(i.title)} (\`${i.id}\`)`,
          },
        })),
      );
    }
    case 'status': {
      const ps = await listProjects(env.DB);
      const dot = (h: string | null) =>
        h === 'red' ? ':red_circle:' : h === 'yellow' ? ':large_yellow_circle:' : ':large_green_circle:';
      return eph(
        ps
          .map(
            (x) =>
              `${dot(x.computed_health ?? x.health)} *${x.name}* · ${x.phase ?? '?'} · ${x.active_requests} active, ${x.queued_requests} queued, ${x.open_items} need you${x.summary ? `\n      ${escape(truncate(x.summary, 120))}` : ''}`,
          )
          .join('\n') || 'No projects yet.',
      );
    }
    case 'new':
      bg(async () => {
        const r = await svc.newProject(env, { name: p.name, idea: p.idea, private: true }, actor);
        return `:sparkles: Created <${r.url}|${r.repo}>. The kickoff agent is starting (${r.request.id}).`;
      });
      return eph(`Creating \`${p.name}\`…`);
    case 'revise':
      bg(async () => {
        const r = await svc.revise(env, p.id, p.text, actor);
        return r.mode === 'new-request'
          ? `Opened revision ${r.request.id} (the original had shipped).`
          : `Sent to the agent on ${r.mode === 'pr-comment' ? 'the PR' : 'the issue'}.`;
      });
      return eph(`Revising ${p.id}…`);
    case 'request':
      bg(async () => {
        const r = await svc.request(
          env,
          { project: p.project, text: p.text, priority: p.priority, type: p.type },
          actor,
        );
        if ('needs_project' in r) return r.message;
        return `:inbox_tray: ${r.id} filed on \`${r.repo}\`: <${r.issue_url}|${escape(r.title)}> (${r.state === 'queued' ? 'queued' : 'agent starting'}).`;
      });
      return eph(`Filing on \`${p.project}\`…`);
  }
}

export async function slackInteraction(req: Request, env: Env, ctx: ExecutionContext) {
  const raw = await req.text();
  if (
    !env.SLACK_SIGNING_SECRET ||
    !(await verifySlack(
      env.SLACK_SIGNING_SECRET,
      req.headers.get('X-Slack-Request-Timestamp'),
      raw,
      req.headers.get('X-Slack-Signature'),
    ))
  )
    return new Response('bad signature', { status: 401 });
  const payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}');
  if (!slackAllowed(env, payload.user?.id)) return eph('You are not allowed to use project-hq here.');
  const actor = actorOf(payload.user);
  const responseUrl: string | undefined = payload.response_url;

  // Message shortcut: "Send to project…" → ask which project.
  if (payload.type === 'message_action' && payload.callback_id === 'pmo_send_to_project') {
    const pendingId = shortId('P', 10);
    const text = `${payload.message?.text ?? ''}\n\n_From Slack: ${payload.message?.permalink ?? ''}_`.trim();
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .bind(`slack-pending:${pendingId}`, text)
      .run();
    const projects = await listProjects(env.DB);
    if (responseUrl)
      ctx.waitUntil(
        fetch(responseUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            response_type: 'ephemeral',
            text: 'Send to which project?',
            blocks: [
              {
                type: 'section',
                text: { type: 'mrkdwn', text: `*Send to project:*\n>${escape(truncate(text, 300))}` },
              },
              {
                type: 'actions',
                block_id: `pmo_route:${pendingId}`,
                elements: [
                  {
                    type: 'static_select',
                    action_id: 'pmo_route_select',
                    placeholder: { type: 'plain_text', text: 'Project' },
                    options: projects
                      .slice(0, 100)
                      .map((x) => ({ text: { type: 'plain_text', text: x.name }, value: x.repo })),
                  },
                ],
              },
            ],
          }),
        }),
      );
    return new Response('');
  }

  if (payload.type === 'block_actions') {
    for (const a of payload.actions ?? []) {
      if (a.action_id === 'pmo_route_select') {
        const pendingId = String(a.block_id).split(':')[1];
        const key = `slack-pending:${pendingId}`;
        const text = (
          await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>()
        )?.value;
        if (!text || !responseUrl) continue;
        ctx.waitUntil(
          (async () => {
            const r = await svc.request(env, { project: a.selected_option.value, text }, actor);
            await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
            await respond(
              responseUrl,
              'needs_project' in r
                ? r.message
                : `:inbox_tray: ${r.id} filed on \`${r.repo}\`: <${r.issue_url}|${escape(r.title)}>`,
              true,
            );
          })().catch((e) => respond(responseUrl, `:warning: ${e instanceof Error ? e.message : e}`)),
        );
      } else if (String(a.action_id).startsWith('pmo_answer_')) {
        const [itemId, choice] = String(a.value).split('|');
        ctx.waitUntil(
          (async () => {
            const it = await svc.answer(env, itemId!, { choice }, actor);
            if (responseUrl)
              await respond(
                responseUrl,
                `:white_check_mark: Answered *${choice}* on \`${it.repo}\`: ${escape(it.title)}. The agent is resuming.`,
                true,
              );
          })().catch(async (e) => {
            if (responseUrl) await respond(responseUrl, `:warning: ${e instanceof Error ? e.message : e}`);
          }),
        );
      }
    }
    return new Response('');
  }
  return new Response('');
}
