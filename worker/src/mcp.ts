/**
 * project-hq as an MCP server: request changes, revise them, answer decisions and start projects from any
 * Claude Code or claude.ai session. Auth: Bearer PMO_API_TOKEN (Claude Code: `claude mcp add --transport http pmo <url>/mcp --header "Authorization: Bearer …"`).
 */
import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import type { Actor, Env } from './env';
import { PRIORITIES, REQUEST_TYPES } from './requests';
import { svc } from './service';
import { allowedLogins } from './auth';
import { safeEqual } from './util';

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }],
});

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

export function buildServer(env: Env, actor: Actor) {
  const server = new McpServer(
    { name: 'project-hq', version: '0.1.0' },
    {
      capabilities: { tools: { listChanged: false } },
      instructions:
        "project-hq manages the user's side projects (one GitHub repo each), built by agents. Use request_change to ask a project for a feature, change, bug fix or revision; revise_request to adjust work in flight; list_inbox/answer_decision for the few things that need the human. Projects can be named by repo name.",
    },
  );
  const tool = <S extends z.ZodObject>(
    name: string,
    cfg: { title: string; description: string; inputSchema?: S; annotations: typeof read },
    fn: (a: z.output<S>) => Promise<unknown>,
  ) =>
    server.registerTool(
      name,
      cfg as never,
      (async (args: z.output<S>) => {
        try {
          return ok(await fn(cfg.inputSchema ? args : ({} as z.output<S>)));
        } catch (e) {
          return fail(e);
        }
      }) as never,
    );

  const project = z.string().describe('Repo name ("recipe-box") or owner/name');

  tool(
    'list_projects',
    {
      title: 'List projects',
      description: 'All managed projects with health, phase, open inbox items and request counts.',
      annotations: read,
    },
    () => svc.projects(env),
  );
  tool(
    'get_project',
    {
      title: 'Get project',
      description: 'One project: status, inbox items and recent requests.',
      inputSchema: z.object({ project }),
      annotations: read,
    },
    (a) => svc.project(env, a.project),
  );
  tool(
    'list_inbox',
    {
      title: 'List inbox',
      description: 'Things that need the human: decisions, actions, reviews and alerts, most urgent first.',
      inputSchema: z.object({ project: project.optional() }),
      annotations: read,
    },
    (a) => svc.inbox(env, a.project),
  );
  tool(
    'answer_decision',
    {
      title: 'Answer an inbox item',
      description:
        'Answer a decision (choice = option key like "A"), approve/request changes on a review (choice "approve" or "changes"), mark an action done ("done"), or send guidance (text). Posts the answer on GitHub and wakes the agent.',
      inputSchema: z.object({ item_id: z.string(), choice: z.string().optional(), text: z.string().optional() }),
      annotations: write,
    },
    (a) => svc.answer(env, a.item_id, { choice: a.choice, text: a.text }, actor),
  );
  tool(
    'request_change',
    {
      title: 'Request a change',
      description:
        "Ask a project's agent for a feature, change, bug fix, revision or answer. Opens a tracked issue; the agent triages, builds and ships it. Omit project to have it routed (you may be asked to confirm).",
      inputSchema: z.object({
        project: project.optional(),
        text: z.string().describe('What you want, in your own words'),
        type: z.enum(REQUEST_TYPES).optional(),
        priority: z.enum(PRIORITIES).optional().describe('now jumps the queue; later waits'),
        title: z.string().optional(),
      }),
      annotations: write,
    },
    (a) =>
      svc.request(env, { project: a.project, text: a.text, type: a.type, priority: a.priority, title: a.title }, actor),
  );
  tool(
    'list_requests',
    {
      title: 'List requests',
      description:
        'Requests, optionally for one project or state (queued, received, triaged, building, review, shipped, closed, cancelled).',
      inputSchema: z.object({
        project: project.optional(),
        state: z.string().optional(),
        open_only: z.boolean().optional(),
      }),
      annotations: read,
    },
    (a) => svc.listRequests(env, { project: a.project, state: a.state, open: a.open_only }),
  );
  tool(
    'get_request',
    {
      title: 'Get request',
      description: 'A request with its state, issue/PR links, CI, history and any open questions.',
      inputSchema: z.object({ id: z.string() }),
      annotations: read,
    },
    (a) => svc.getRequest(env, a.id),
  );
  tool(
    'revise_request',
    {
      title: 'Revise a request',
      description:
        'Change or refine a request. In flight: sent to the agent on the same PR. Already shipped: opens a linked revision request.',
      inputSchema: z.object({ id: z.string(), text: z.string() }),
      annotations: write,
    },
    (a) => svc.revise(env, a.id, a.text, actor),
  );
  tool(
    'reprioritize',
    {
      title: 'Reprioritize a request',
      description: 'Change priority and/or move to the top or bottom of the project queue.',
      inputSchema: z.object({
        id: z.string(),
        priority: z.enum(PRIORITIES).optional(),
        position: z.enum(['top', 'bottom']).optional(),
      }),
      annotations: write,
    },
    (a) => svc.reprioritize(env, a.id, { priority: a.priority, position: a.position }, actor),
  );
  tool(
    'cancel_request',
    {
      title: 'Cancel a request',
      description: 'Stop work on a request and close its issue.',
      inputSchema: z.object({ id: z.string(), reason: z.string().optional() }),
      annotations: { ...write, destructiveHint: true },
    },
    (a) => svc.cancel(env, a.id, actor, a.reason),
  );
  tool(
    'create_project',
    {
      title: 'Create a project',
      description:
        'Spin up a new project repo from an idea: repo, ADLC skeleton, agent workflows, and a kickoff request that starts the agent. Private by default.',
      inputSchema: z.object({
        name: z.string().describe('Repo name'),
        idea: z.string().describe('A paragraph describing the idea'),
        private: z.boolean().optional(),
        autonomy: z.enum(['owner', 'gated']).optional(),
      }),
      annotations: write,
    },
    (a) => svc.newProject(env, { name: a.name, idea: a.idea, private: a.private ?? true, autonomy: a.autonomy }, actor),
  );
  return server;
}

export async function handleMcp(request: Request, env: Env, ctx: ExecutionContext) {
  const h = request.headers.get('Authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!env.PMO_API_TOKEN || !token || !safeEqual(token, env.PMO_API_TOKEN))
    return new Response(JSON.stringify({ error: 'Unauthorized: send Authorization: Bearer <PMO_API_TOKEN>' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  const actor: Actor = { login: allowedLogins(env)[0] ?? 'owner', via: 'mcp' };
  return createMcpHandler(() => buildServer(env, actor) as never, { route: '/mcp' })(request, env, ctx);
}
