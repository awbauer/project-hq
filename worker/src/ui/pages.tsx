import type { Item } from '../items';
import { options } from '../items';
import type { ProjectRow } from '../projects';
import { health } from '../projects';
import type { Request } from '../requests';
import { PRIORITIES, REQUEST_TYPES } from '../requests';
import { ago } from './layout';

const KIND: Record<string, string> = { decision: 'Decision', action: 'Action', review: 'Review', alert: 'Alert' };
const shortRepo = (r: string) => r.split('/')[1] ?? r;

export function ItemCard({ it }: { it: Item }) {
  const opts = options(it);
  const rec = (it.recommendation ?? '').trim().toUpperCase();
  return (
    <div class="card" id={it.id}>
      <div class="row">
        <span class={`dot ${it.severity}`} title={it.severity}></span>
        <b>{KIND[it.kind] ?? it.kind}</b>
        <a class="chip" href={`/p/${it.repo}`}>
          {shortRepo(it.repo)}
        </a>
        {it.deadline ? (
          <span class="chip">
            due {it.deadline}
            {it.default_choice ? ` → ${it.default_choice}` : ''}
          </span>
        ) : null}
        {it.request_id ? (
          <a class="chip" href={`/r/${it.request_id}`}>
            {it.request_id}
          </a>
        ) : null}
        <span class="muted small" style="margin-left:auto">
          {ago(it.created_at)}
        </span>
      </div>
      <div style="margin-top:6px;font-weight:600">{it.url ? <a href={it.url}>{it.title}</a> : it.title}</div>
      {it.body ? <div class="body muted">{it.body.slice(0, 1200)}</div> : null}
      {it.recommendation ? (
        <div class="rec">
          <b>Agent recommends:</b> {it.recommendation}
        </div>
      ) : null}
      <form method="post" action={`/ui/items/${it.id}/answer`}>
        {opts.length ? (
          <div class="opts">
            {opts.map((o) => (
              <button
                name="choice"
                value={o.key}
                class={
                  rec.startsWith(o.key.toUpperCase()) || (it.kind === 'review' && o.key === 'approve') ? 'primary' : ''
                }
              >
                {o.key.length <= 2 ? `${o.key}: ` : ''}
                {o.label}
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          name="text"
          placeholder={
            opts.length ? 'Optional note to the agent (sent with your choice)' : 'Your answer or guidance for the agent'
          }
        ></textarea>
        <div class="row" style="margin-top:6px">
          {!opts.length ? <button class="primary">Send</button> : null}
          <button class="link" formaction={`/ui/items/${it.id}/snooze`}>
            Snooze 1 day
          </button>
          <button class="link" formaction={`/ui/items/${it.id}/dismiss`}>
            Dismiss
          </button>
        </div>
      </form>
    </div>
  );
}

export function Inbox({ items, active, shipped }: { items: Item[]; active: number; shipped: Request[] }) {
  return (
    <>
      <h1>Needs you</h1>
      <p class="muted small">
        Only decisions, actions only you can take, reviews, and things agents couldn't fix. {active} request(s) in
        flight.
      </p>
      {items.length ? (
        items.map((it) => <ItemCard it={it} />)
      ) : (
        <div class="card empty">Nothing needs you. Agents are on it.</div>
      )}
      {shipped.length ? (
        <>
          <h2>Shipped this week</h2>
          {shipped.map((r) => (
            <div class="row small" style="margin-bottom:4px">
              <span class="chip st-shipped">shipped</span>
              <span class="muted">{shortRepo(r.repo)}</span>
              <a href={`/r/${r.id}`}>{r.title}</a>
              <span class="muted">{ago(r.shipped_at)}</span>
            </div>
          ))}
        </>
      ) : null}
    </>
  );
}

export function Projects({ projects }: { projects: ProjectRow[] }) {
  if (!projects.length)
    return (
      <div class="card empty">
        No projects yet. Add the <code>pmo-managed</code> topic to a repo where the project-hq GitHub App is installed,
        or start a <a href="/new">new idea</a>.
      </div>
    );
  return (
    <>
      <h1>Projects</h1>
      <div class="grid">
        {projects.map((p) => (
          <a class="card" href={`/p/${p.repo}`} style="color:inherit;text-decoration:none">
            <div class="row">
              <span class={`dot ${health(p)}`}></span>
              <b>{p.name}</b>
              <span class="chip">{p.phase ?? '-'}</span>
              {p.autonomy === 'gated' ? <span class="chip">gated</span> : null}
              {!p.onboarded ? <span class="chip st-queued">onboarding</span> : null}
            </div>
            <div class="small" style="margin:6px 0">
              {p.summary ?? p.description ?? ''}
            </div>
            {p.next ? <div class="small muted">Next: {p.next}</div> : null}
            <div class="row small muted" style="margin-top:8px">
              {p.open_items ? <span style="color:var(--red)">{p.open_items} need you</span> : null}
              <span>{p.active_requests} active</span>
              <span>{p.queued_requests} queued</span>
              <span>CI {p.ci_state ?? '-'}</span>
              <span>pushed {ago(p.pushed_at)}</span>
            </div>
          </a>
        ))}
      </div>
    </>
  );
}

export function RequestForm({ repo }: { repo: string }) {
  return (
    <form class="card" method="post" action="/ui/requests" enctype="multipart/form-data">
      <input type="hidden" name="project" value={repo} />
      <div class="row" style="margin-bottom:8px">
        <b>Request a change</b>
        <select name="type">
          {REQUEST_TYPES.map((t) => (
            <option value={t}>{t}</option>
          ))}
        </select>
        <select name="priority">
          {PRIORITIES.map((p) => (
            <option value={p} selected={p === 'next'}>
              {p}
            </option>
          ))}
        </select>
      </div>
      <textarea
        name="text"
        required
        placeholder="What do you want? Plain words are fine; the agent asks only if it has to."
      ></textarea>
      <div class="row" style="margin-top:8px">
        <input type="file" name="file" accept="image/*" />
        <button class="primary" style="margin-left:auto">
          Send to agent
        </button>
      </div>
    </form>
  );
}

export function RequestRows({
  requests,
  showRepo = true,
  queueControls = false,
}: {
  requests: Request[];
  showRepo?: boolean;
  queueControls?: boolean;
}) {
  if (!requests.length) return <div class="muted small">None.</div>;
  return (
    <table>
      <tr>
        <th>Request</th>
        {showRepo ? <th>Project</th> : null}
        <th>State</th>
        <th>Priority</th>
        <th>Links</th>
        <th>Updated</th>
      </tr>
      {requests.map((r) => (
        <tr>
          <td>
            <a href={`/r/${r.id}`}>{r.title}</a>{' '}
            <span class="muted small">
              {r.id} · {r.type}
            </span>
          </td>
          {showRepo ? <td class="small">{shortRepo(r.repo)}</td> : null}
          <td>
            <span class={`chip st-${r.state}`}>{r.state}</span>
          </td>
          <td class="small">
            {r.priority}
            {queueControls && r.state === 'queued' ? (
              <form class="inline" method="post" action={`/ui/requests/${r.id}/reprioritize`}>
                <button class="link" name="position" value="top" title="Move to top">
                  ↑
                </button>
              </form>
            ) : null}
          </td>
          <td class="small">
            {r.issue_url ? <a href={r.issue_url}>issue</a> : null} {r.pr_url ? <a href={r.pr_url}>PR</a> : null}
          </td>
          <td class="small muted">{ago(r.updated_at)}</td>
        </tr>
      ))}
    </table>
  );
}

export function ProjectPage({ p, items, requests }: { p: ProjectRow; items: Item[]; requests: Request[] }) {
  const open = requests.filter((r) => !['shipped', 'closed', 'cancelled'].includes(r.state));
  const done = requests.filter((r) => ['shipped', 'closed', 'cancelled'].includes(r.state));
  return (
    <>
      <div class="row">
        <span class={`dot ${health(p)}`}></span>
        <h1 style="margin:0">{p.name}</h1>
        <span class="chip">{p.phase ?? '-'}</span>
        <span class="chip">{p.autonomy}</span>
        {p.stack ? <span class="chip">{p.stack}</span> : null}
        <span style="margin-left:auto" class="small">
          {p.html_url ? <a href={p.html_url}>GitHub</a> : null}{' '}
          {p.deploy_url ? <a href={p.deploy_url}>· Live</a> : null}
        </span>
      </div>
      <p>{p.summary ?? p.description}</p>
      {p.next ? <p class="small muted">Next: {p.next}</p> : null}
      <p class="small muted">
        CI {p.ci_state ?? '-'} · {p.open_prs} open PRs · {p.open_issues} open issues · WIP limit {p.wip_limit} · status
        updated {p.status_updated ?? '-'} · synced {ago(p.synced_at)}
      </p>
      <RequestForm repo={p.repo} />
      {items.length ? (
        <>
          <h2>Needs you</h2>
          {items.map((it) => (
            <ItemCard it={it} />
          ))}
        </>
      ) : null}
      <h2>Open requests</h2>
      <div class="card">
        <RequestRows requests={open} showRepo={false} queueControls />
      </div>
      <h2>Done</h2>
      <div class="card">
        <RequestRows requests={done.slice(0, 20)} showRepo={false} />
      </div>
    </>
  );
}

export function RequestsPage({ requests, state }: { requests: Request[]; state?: string }) {
  const states = ['', 'queued', 'received', 'triaged', 'building', 'review', 'shipped', 'closed', 'cancelled'];
  return (
    <>
      <h1>Requests</h1>
      <div class="row small" style="margin-bottom:10px">
        {states.map((s) => (
          <a class={`chip ${s === (state ?? '') ? 'st-building' : ''}`} href={s ? `/requests?state=${s}` : '/requests'}>
            {s || 'all'}
          </a>
        ))}
      </div>
      <div class="card">
        <RequestRows requests={requests} />
      </div>
    </>
  );
}

export function RequestPage({
  r,
  events,
  questions,
}: {
  r: Request;
  events: { kind: string; detail: string | null; at: string }[];
  questions: Item[];
}) {
  const done = ['shipped', 'closed', 'cancelled'].includes(r.state);
  return (
    <>
      <div class="row">
        <h1 style="margin:0">{r.title}</h1>
        <span class={`chip st-${r.state}`}>{r.state}</span>
      </div>
      <p class="small muted">
        {r.id} · {r.type} · {r.priority} · <a href={`/p/${r.repo}`}>{r.repo}</a> ·{' '}
        {r.issue_url ? <a href={r.issue_url}>issue #{r.issue_number}</a> : null}
        {r.pr_url ? (
          <>
            {' '}
            · <a href={r.pr_url}>PR #{r.pr_number}</a>
          </>
        ) : null}
        {r.size ? ` · ${r.size}` : ''}
        {r.parent_id ? (
          <>
            {' '}
            · revision of <a href={`/r/${r.parent_id}`}>{r.parent_id}</a>
          </>
        ) : null}
      </p>
      <div class="card body">{r.body}</div>
      {questions.map((it) => (
        <ItemCard it={it} />
      ))}
      <form class="card" method="post" action={`/ui/requests/${r.id}/revise`} enctype="multipart/form-data">
        <b>{done ? 'Ask for a follow-up revision' : 'Revise'}</b>
        <p class="small muted">
          {done
            ? 'Opens a new request linked to this one.'
            : r.pr_number
              ? 'Sent to the agent on the same PR.'
              : 'Sent to the agent on the request issue.'}
        </p>
        <textarea name="text" required placeholder="What should change?"></textarea>
        <div class="row" style="margin-top:8px">
          <input type="file" name="file" accept="image/*" />
          <button class="primary" style="margin-left:auto">
            Send
          </button>
        </div>
      </form>
      {!done ? (
        <div class="row">
          <form class="inline" method="post" action={`/ui/requests/${r.id}/reprioritize`}>
            <select name="priority">
              {PRIORITIES.map((p) => (
                <option value={p} selected={p === r.priority}>
                  {p}
                </option>
              ))}
            </select>
            <button>Set priority</button>
          </form>
          <form
            class="inline"
            method="post"
            action={`/ui/requests/${r.id}/cancel`}
            onsubmit="return confirm('Cancel this request and close its issue?')"
          >
            <button class="link">Cancel request</button>
          </form>
        </div>
      ) : null}
      <h2>History</h2>
      <table>
        {events.map((e) => (
          <tr>
            <td class="small muted" style="white-space:nowrap">
              {e.at.slice(0, 16).replace('T', ' ')}
            </td>
            <td class="small">{e.kind}</td>
            <td class="small muted">{e.detail}</td>
          </tr>
        ))}
      </table>
    </>
  );
}

export function NewProject() {
  return (
    <>
      <h1>New idea</h1>
      <form class="card" method="post" action="/ui/projects">
        <p class="small muted">
          Creates a repo with the project-hq skeleton and agent workflows, then starts a kickoff request: the agent
          picks a stack, writes the spec and plan, and opens the first PR.
        </p>
        <label>
          Repo name
          <br />
          <input name="name" required pattern="[A-Za-z0-9._\-]+" placeholder="my-new-idea" />
        </label>
        <p>
          <label>
            The idea
            <textarea
              name="idea"
              required
              style="min-height:140px"
              placeholder="What is it, who is it for, what does a first version do?"
            ></textarea>
          </label>
        </p>
        <div class="row">
          <label>
            <input type="checkbox" name="private" value="1" checked /> Private repo
          </label>
          <select name="autonomy">
            <option value="owner">Owner mode: agents merge &amp; deploy</option>
            <option value="gated">Gated: I merge</option>
          </select>
          <button class="primary" style="margin-left:auto">
            Create project
          </button>
        </div>
      </form>
    </>
  );
}

export function Settings(props: {
  checks: [string, boolean, string][];
  quiet: string;
  lastSweep: string | null;
  origin: string;
}) {
  return (
    <>
      <h1>Settings</h1>
      <div class="card">
        <h2 style="margin-top:0">Connections</h2>
        <table>
          {props.checks.map(([name, ok, hint]) => (
            <tr>
              <td>
                <span class={`dot ${ok ? 'green' : 'fyi'}`}></span> {name}
              </td>
              <td class="small muted">{hint}</td>
            </tr>
          ))}
        </table>
        <p class="small muted">Last sweep: {props.lastSweep ? ago(props.lastSweep) : 'never'}</p>
        <div class="row">
          <form class="inline" method="post" action="/ui/sweep">
            <button>Sweep now</button>
          </form>
          <form class="inline" method="post" action="/ui/digest">
            <button>Send digest now</button>
          </form>
        </div>
      </div>
      <form class="card" method="post" action="/ui/settings">
        <h2 style="margin-top:0">Notifications</h2>
        <label>
          Quiet hours (UTC, e.g. <code>22-7</code>; blocking items still notify){' '}
          <input name="quiet_hours_utc" value={props.quiet} />
        </label>{' '}
        <button>Save</button>
      </form>
      <div class="card">
        <h2 style="margin-top:0">Use from Claude and the terminal</h2>
        <p class="small">MCP (Claude Code):</p>
        <pre class="small">
          claude mcp add --transport http pmo {props.origin}/mcp --header "Authorization: Bearer $PMO_API_TOKEN"
        </pre>
        <p class="small">CLI:</p>
        <pre class="small">
          export PMO_URL={props.origin} PMO_API_TOKEN=…{'\n'}npx project-hq request my-app "make the header sticky"
        </pre>
        <p class="small">
          Slack: slash command <code>/pmo</code> → <code>{props.origin}/slack/commands</code>, interactivity →{' '}
          <code>{props.origin}/slack/interactions</code>, message shortcut callback id <code>pmo_send_to_project</code>.
        </p>
      </div>
    </>
  );
}
