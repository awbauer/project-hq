/** An in-memory GitHub REST API, enough for project-hq's calls. Install with vi.stubGlobal('fetch', gh.fetch). */
import { b64 } from '../src/util';

export interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  labels: string[];
  state: 'open' | 'closed';
  pull_request?: object;
  user: { login: string; type: string };
  created_at: string;
  updated_at: string;
  html_url: string;
  draft?: boolean;
}

export class FakeGitHub {
  repo = 'octo/app';
  files = new Map<string, string>();
  issues: FakeIssue[] = [];
  comments: { number: number; body: string }[] = [];
  dispatches: { event_type: string; client_payload: any }[] = [];
  runs: any[] = [];
  calls: string[] = [];
  private next = 1;

  constructor() {
    this.files.set('.pmo/project.yml', 'autonomy: owner\nphase: build\nwip_limit: 1\n');
    this.files.set('AGENTS.md', '# AGENTS.md\nManaged by project-hq.\n');
    this.files.set(
      '.pmo/status.md',
      '---\nhealth: green\nphase: build\nsummary: Building v1\nnext: Login page\nupdated: 2026-11-29\n---\n',
    );
  }

  addIssue(p: Partial<FakeIssue>) {
    const n = p.number ?? this.next++;
    const i: FakeIssue = {
      number: n,
      title: 'issue',
      body: '',
      labels: [],
      state: 'open',
      user: { login: 'claude[bot]', type: 'Bot' },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      html_url: `https://github.com/${this.repo}/issues/${n}`,
      ...p,
    };
    this.issues.push(i);
    return i;
  }

  issueJson(i: FakeIssue) {
    return { ...i, labels: i.labels.map((name) => ({ name })) };
  }

  repoJson() {
    return {
      full_name: this.repo,
      name: this.repo.split('/')[1],
      description: 'A test app',
      html_url: `https://github.com/${this.repo}`,
      private: true,
      default_branch: 'main',
      pushed_at: new Date().toISOString(),
      topics: ['pmo-managed'],
    };
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname;
    this.calls.push(`${method} ${path}`);
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const R = `/repos/${this.repo}`;
    if (url.origin !== 'https://gh.test') return json({ ok: true }); // Slack etc.

    if (path === '/app/installations' && method === 'GET')
      return json(url.searchParams.get('page') === '1' ? [{ id: 7 }] : []);
    if (path === '/app/installations/7/access_tokens')
      return json({ token: 'inst-token', expires_at: new Date(Date.now() + 3600_000).toISOString() });
    if (path === '/installation/repositories')
      return json({ repositories: url.searchParams.get('page') === '1' ? [this.repoJson()] : [] });
    if (path === `${R}/installation`) return json({ id: 7 });
    if (path === R) return json(this.repoJson());
    if (path.startsWith(`${R}/contents/`)) {
      const f = this.files.get(decodeURIComponent(path.slice(`${R}/contents/`.length)));
      return f == null ? json({ message: 'Not Found' }, 404) : json({ content: b64(new TextEncoder().encode(f)) });
    }
    if (path === `${R}/issues` && method === 'GET')
      return json(
        url.searchParams.get('page') === '1'
          ? this.issues.filter((i) => i.state === 'open').map((i) => this.issueJson(i))
          : [],
      );
    if (path === `${R}/issues` && method === 'POST') {
      const i = this.addIssue({
        title: body.title,
        body: body.body,
        labels: body.labels ?? [],
        user: { login: 'project-hq-test[bot]', type: 'Bot' },
      });
      return json(this.issueJson(i), 201);
    }
    let m = path.match(new RegExp(`^${R}/issues/(\\d+)(/.*)?$`));
    if (m) {
      const n = Number(m[1]);
      const issue = this.issues.find((i) => i.number === n);
      if (!issue) return json({ message: 'Not Found' }, 404);
      const rest = m[2] ?? '';
      if (rest === '/comments' && method === 'POST') {
        this.comments.push({ number: n, body: body.body });
        return json({ id: this.comments.length }, 201);
      }
      if (rest === '/comments' && method === 'GET') return json(this.comments.filter((c) => c.number === n));
      if (rest === '/labels' && method === 'POST') {
        for (const l of body.labels) if (!issue.labels.includes(l)) issue.labels.push(l);
        return json(issue.labels.map((name) => ({ name })));
      }
      const lm = rest.match(/^\/labels\/(.+)$/);
      if (lm && method === 'DELETE') {
        const l = decodeURIComponent(lm[1]!);
        if (!issue.labels.includes(l)) return json({ message: 'Label does not exist' }, 404);
        issue.labels = issue.labels.filter((x) => x !== l);
        return json([]);
      }
      if (rest === '' && method === 'PATCH') {
        Object.assign(issue, body);
        return json(this.issueJson(issue));
      }
    }
    if (path === `${R}/dispatches`) {
      this.dispatches.push(body);
      return new Response(null, { status: 204 });
    }
    if (path === `${R}/actions/runs`) return json({ workflow_runs: this.runs });
    if (path.startsWith(`${R}/actions/workflows/`)) return json({ workflow_runs: [] });
    if (path.startsWith(`${R}/dependabot`)) return json({ message: 'no' }, 403);
    return json({ message: `fake: unhandled ${method} ${path}` }, 404);
  };
}
