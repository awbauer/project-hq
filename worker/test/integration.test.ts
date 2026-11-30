import { env as baseEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { handleGitHubEvent } from '../src/github/webhooks';
import { app } from '../src/index';
import { listInbox } from '../src/items';
import { getRequest, listRequests } from '../src/requests';
import { svc } from '../src/service';
import { sweep } from '../src/sweep';
import { b64, hmacHex } from '../src/util';
import { FakeGitHub } from './fakegithub';

let env: Env;
let gh: FakeGitHub;
const me = { login: 'octo', via: 'ui' as const };
const ctx = {
  waitUntil: (p: Promise<unknown>) => void p.catch(() => undefined),
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

beforeAll(async () => {
  const kp = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', kp.privateKey)) as ArrayBuffer);
  env = {
    ...(baseEnv as unknown as Env),
    GITHUB_APP_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${b64(pkcs8)}\n-----END PRIVATE KEY-----`,
  };
});

beforeEach(async () => {
  gh = new FakeGitHub();
  vi.stubGlobal('fetch', gh.fetch);
  for (const t of ['projects', 'items', 'requests', 'request_events', 'dispatches', 'events', 'settings', 'sessions'])
    await env.DB.exec(`DELETE FROM ${t}`);
});
afterEach(() => vi.unstubAllGlobals());

const DECISION =
  '### Question\n\nWhich auth?\n\n### Options\n\nA: Magic link\nB: GitHub OAuth\n\n### Recommendation\n\nB, simplest for you\n\n### Default if no answer\n\nB\n\n### Deadline\n\n2026-12-03\n\n### Severity\n\nsoon';

describe('sweep → inbox → answer', () => {
  it('discovers the repo, surfaces agent decisions, dispatches CI fixes, and answers write back to GitHub', async () => {
    gh.addIssue({ title: 'Decision: auth provider', body: DECISION, labels: ['human:decision'] });
    gh.runs = [
      {
        path: '.github/workflows/ci.yml',
        status: 'completed',
        conclusion: 'failure',
        created_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
        html_url: 'https://run/1',
      },
    ];

    const res = await sweep(env);
    expect(res.repos).toBe(1);
    const proj = await env.DB.prepare('SELECT * FROM projects').first<any>();
    expect(proj).toMatchObject({
      repo: 'octo/app',
      onboarded: 1,
      phase: 'build',
      summary: 'Building v1',
      ci_state: 'failure',
      computed_health: 'red',
    });

    const inbox = await listInbox(env.DB);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      kind: 'decision',
      title: 'Decision: auth provider',
      default_choice: 'B',
      deadline: '2026-12-03',
    });
    expect(gh.dispatches.map((d) => d.client_payload.ref)).toEqual(['ci-red:ci.yml']);

    await sweep(env); // idempotent: no duplicate items, no re-dispatch inside the window
    expect(await listInbox(env.DB)).toHaveLength(1);
    expect(gh.dispatches).toHaveLength(1);

    await svc.answer(env, inbox[0]!.id, { choice: 'B', text: 'Use the existing GitHub app.' }, me);
    const c = gh.comments.at(-1)!;
    expect(c.body).toMatch(/^@claude \*\*Decision:\*\* B: GitHub OAuth/);
    expect(c.body).toContain('Use the existing GitHub app.');
    expect(gh.issues[0]!.labels).toEqual([]); // human:decision removed; the @claude comment wakes the agent
    expect(await listInbox(env.DB)).toHaveLength(0);

    await sweep(env); // the label is gone on GitHub, so the item stays resolved
    expect(await listInbox(env.DB)).toHaveLength(0);
  });

  it('rejects unknown options', async () => {
    gh.addIssue({ body: DECISION, labels: ['human:decision'] });
    await sweep(env);
    const [it] = await listInbox(env.DB);
    await expect(svc.answer(env, it!.id, { choice: 'Z' }, me)).rejects.toThrow(/Unknown option/);
  });
});

describe('requests', () => {
  beforeEach(async () => {
    await sweep(env);
  });

  it('starts one request, queues the next, tracks the PR via webhooks, ships, and promotes the queue', async () => {
    const a = await svc.request(env, { project: 'app', text: 'Add dark mode\nRespect the system setting.' }, me);
    const b = await svc.request(env, { project: 'octo/app', text: 'Export CSV', priority: 'later' }, me);
    if ('needs_project' in a || 'needs_project' in b) throw new Error('routing');
    expect(a).toMatchObject({ state: 'received', title: 'Add dark mode', issue_number: 1 });
    expect(b.state).toBe('queued');
    expect(gh.issues[0]!.labels).toEqual(['pmo:request', 'type:feature', 'priority:next', 'agent:ready']);
    expect(gh.issues[1]!.labels).toContain('pmo:queued');
    expect(gh.issues[0]!.body).toContain(`<!-- pmo-request:${a.id} -->`);

    // Agent triages, opens a PR, which merges.
    const wait = (p: Promise<unknown>) => void p;
    gh.issues[0]!.labels.push('pmo:triaged', 'size:small');
    await handleGitHubEvent(
      env,
      'issues',
      {
        action: 'labeled',
        repository: { full_name: 'octo/app' },
        issue: gh.issueJson(gh.issues[0]!),
        sender: { login: 'claude[bot]' },
      },
      wait,
    );
    expect((await getRequest(env.DB, a.id))!).toMatchObject({ state: 'triaged', size: 'small' });

    gh.addIssue({ number: 40, title: 'Dark mode', labels: [], pull_request: {} });
    const pr = {
      number: 40,
      title: 'Dark mode',
      body: 'Closes #1',
      html_url: 'https://github.com/octo/app/pull/40',
      state: 'open',
      labels: [],
      user: { login: 'claude[bot]', type: 'Bot' },
      merged: false,
    };
    await handleGitHubEvent(
      env,
      'pull_request',
      { action: 'opened', repository: { full_name: 'octo/app' }, pull_request: pr },
      wait,
    );
    expect((await getRequest(env.DB, a.id))!).toMatchObject({ state: 'building', pr_number: 40 });

    // Revision while in flight goes to the same PR.
    const rev = await svc.revise(env, a.id, 'Make the toggle bigger', me);
    expect(rev.mode).toBe('pr-comment');
    expect(gh.comments.at(-1)).toMatchObject({ number: 40 });
    expect(gh.comments.at(-1)!.body).toMatch(/^@claude \*\*Revision requested\*\*/);

    await handleGitHubEvent(
      env,
      'pull_request',
      {
        action: 'closed',
        repository: { full_name: 'octo/app' },
        pull_request: { ...pr, state: 'closed', merged: true },
      },
      wait,
    );
    const shipped = (await getRequest(env.DB, a.id))!;
    expect(shipped.state).toBe('shipped');
    expect(shipped.shipped_at).toBeTruthy();

    // Queue promotion: the next request starts.
    const nextUp = (await getRequest(env.DB, b.id))!;
    expect(nextUp.state).toBe('received');
    expect(gh.issues[1]!.labels).toContain('agent:ready');
    expect(gh.issues[1]!.labels).not.toContain('pmo:queued');

    // Revising a shipped request opens a linked revision.
    const child = await svc.revise(env, a.id, 'Also the settings page', me);
    expect(child.mode).toBe('new-request');
    expect(child.request).toMatchObject({ type: 'revision', parent_id: a.id });
  });

  it('surfaces a question on a request issue as an inbox item linked to the request', async () => {
    const a = await svc.request(env, { project: 'app', text: 'Add payments' }, me);
    if ('needs_project' in a) throw new Error();
    const issue = gh.issues[0]!;
    issue.labels.push('human:decision');
    gh.comments.push({ number: issue.number, body: DECISION });
    await handleGitHubEvent(
      env,
      'issue_comment',
      {
        action: 'created',
        repository: { full_name: 'octo/app' },
        issue: gh.issueJson(issue),
        comment: { body: DECISION },
      },
      () => {},
    );
    const got = await svc.getRequest(env, a.id);
    expect(got.open_questions).toHaveLength(1);
    expect(got.open_questions[0]).toMatchObject({ kind: 'decision', request_id: a.id });
  });

  it('asks which project when none is given and it cannot tell', async () => {
    const r = await svc.request(env, { text: 'make it faster' }, me);
    expect(r).toMatchObject({ needs_project: true });
    expect(await listRequests(env.DB)).toHaveLength(0);
  });

  it('cancels and reprioritizes', async () => {
    const a = await svc.request(env, { project: 'app', text: 'One' }, me);
    const b = await svc.request(env, { project: 'app', text: 'Two', priority: 'later' }, me);
    if ('needs_project' in a || 'needs_project' in b) throw new Error();
    await svc.reprioritize(env, b.id, { priority: 'now' }, me);
    expect((await getRequest(env.DB, b.id))!.state).toBe('received'); // `now` may exceed WIP by one
    expect(gh.issues[1]!.labels).toContain('priority:now');
    await svc.cancel(env, a.id, me, 'not needed');
    expect((await getRequest(env.DB, a.id))!.state).toBe('cancelled');
    expect(gh.issues[0]!.state).toBe('closed');
  });
});

describe('HTTP surface', () => {
  const call = (path: string, init: RequestInit = {}) =>
    app.fetch(new Request(`https://hq.test${path}`, init), env, ctx);

  it('rejects unsigned webhooks and accepts signed ones', async () => {
    expect((await call('/webhooks/github', { method: 'POST', body: '{}' })).status).toBe(401);
    const body = JSON.stringify({ zen: 'hi' });
    const res = await call('/webhooks/github', {
      method: 'POST',
      body,
      headers: { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': `sha256=${await hmacHex('whsec', body)}` },
    });
    expect(res.status).toBe(200);
  });

  it('requires a token for the API and serves requests with it', async () => {
    await sweep(env);
    expect((await call('/api/inbox')).status).toBe(401);
    const auth = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
    const created = await call('/api/requests', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ project: 'app', text: 'Sticky header', type: 'change' }),
    });
    expect(created.status).toBe(201);
    const r = (await created.json()) as any;
    expect(r).toMatchObject({ type: 'change', state: 'received', source: 'cli' });
    const got = (await (await call(`/api/requests/${r.id}`, { headers: auth })).json()) as any;
    expect(got.events.map((e: any) => e.kind)).toEqual(['created']);
    const bad = await call('/api/requests', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ project: 'nope', text: 'x' }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toMatch(/Unknown project/);
  });

  it('redirects the UI to sign-in without a session', async () => {
    const res = await call('/');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/auth/login');
  });

  it('speaks MCP: lists tools and files a request', async () => {
    await sweep(env);
    const headers = {
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    };
    expect((await call('/mcp', { method: 'POST', body: '{}' })).status).toBe(401);
    const rpc = async (id: number, method: string, params: unknown = {}) => {
      const res = await call('/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      });
      const text = await res.text();
      const line = text.split('\n').find((l) => l.startsWith('data: '));
      return JSON.parse(line ? line.slice(6) : text);
    };
    await rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    });
    const tools = await rpc(2, 'tools/list');
    expect(tools.result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining([
        'request_change',
        'revise_request',
        'get_request',
        'list_inbox',
        'answer_decision',
        'create_project',
        'list_projects',
      ]),
    );
    const call2 = await rpc(3, 'tools/call', {
      name: 'request_change',
      arguments: { project: 'app', text: 'Change the heading text' },
    });
    const r = JSON.parse(call2.result.content[0].text);
    expect(r).toMatchObject({ state: 'received', source: 'mcp' });
  });
});
