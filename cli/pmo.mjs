#!/usr/bin/env node
// pmo: the project-hq CLI. Needs PMO_URL and PMO_API_TOKEN (or ~/.config/pmo.json with { "url", "token" }).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HELP = `pmo: project-hq from the terminal

  pmo status                              all projects
  pmo inbox [project]                     what needs you
  pmo answer <item-id> <choice> [note…]   answer a decision (A/B…), review (approve/changes) or action (done)
  pmo request <project> <text…> [--type feature|change|bug|revision|question] [--priority now|next|later]
  pmo requests [project] [--state building]
  pmo show <request-id>                   state, links, history, open questions
  pmo revise <request-id> <text…>         change a request in flight (or open a linked revision)
  pmo cancel <request-id> [reason…]
  pmo bump <request-id> [now|next|later]  move to the top of the queue / change priority
  pmo new <repo-name> <idea…> [--public] [--gated]
  pmo sweep                               re-sync from GitHub now

Config: PMO_URL, PMO_API_TOKEN, or ~/.config/pmo.json {"url": "...", "token": "..."}. Add --json for raw output.`;

function config() {
  let file = {};
  try {
    file = JSON.parse(readFileSync(join(homedir(), '.config', 'pmo.json'), 'utf8'));
  } catch {}
  const url = (process.env.PMO_URL ?? file.url ?? '').replace(/\/$/, '');
  const token = process.env.PMO_API_TOKEN ?? file.token;
  if (!url || !token) {
    console.error('Set PMO_URL and PMO_API_TOKEN (or ~/.config/pmo.json).');
    process.exit(2);
  }
  return { url, token };
}

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && ['type', 'priority', 'state', 'project'].includes(k))
        flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

async function api(method, path, body) {
  const { url, token } = config();
  const res = await fetch(`${url}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-PMO-Client': 'cli' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`error: ${data.error ?? res.status}`);
    process.exit(1);
  }
  return data;
}

const dot = (h) => ({ red: '🔴', yellow: '🟡', green: '🟢' })[h] ?? '⚪';
const sev = (s) => ({ blocking: '🔴', soon: '🟠', fyi: '⚪' })[s] ?? '';
const short = (r) => r.split('/')[1] ?? r;

const { pos, flags } = parse(process.argv.slice(2));
const [cmd, ...args] = pos;
const out = (data, pretty) => (flags.json ? console.log(JSON.stringify(data, null, 2)) : pretty(data));

switch (cmd) {
  case 'status':
    out(await api('GET', '/projects'), (ps) => {
      if (!ps.length) return console.log('No projects yet.');
      for (const p of ps) {
        console.log(
          `${dot(p.computed_health ?? p.health)} ${p.name.padEnd(24)} ${String(p.phase ?? '-').padEnd(8)} ${p.active_requests} active  ${p.queued_requests} queued  ${p.open_items ? `${p.open_items} need you` : ''}`,
        );
        if (p.summary) console.log(`   ${p.summary}`);
      }
    });
    break;
  case 'inbox':
    out(await api('GET', `/inbox${args[0] ? `?project=${encodeURIComponent(args[0])}` : ''}`), (items) => {
      if (!items.length) return console.log('✓ Nothing needs you.');
      for (const it of items) {
        console.log(`${sev(it.severity)} ${it.id}  ${it.kind.padEnd(8)} ${short(it.repo)}: ${it.title}`);
        if (it.question && it.question !== it.title) console.log(`     ${it.question.split('\n')[0]}`);
        for (const o of it.options) console.log(`     ${o.key}) ${o.label}`);
        if (it.recommendation) console.log(`     recommends: ${it.recommendation}`);
        if (it.url) console.log(`     ${it.url}`);
      }
    });
    break;
  case 'answer': {
    const [id, choice, ...note] = args;
    if (!id || !choice) throw usage();
    const looksLikeChoice = /^([A-Za-z]|\d{1,2}|approve|changes|done)$/i.test(choice);
    const r = await api(
      'POST',
      `/inbox/${id}/answer`,
      looksLikeChoice ? { choice, text: note.join(' ') || undefined } : { text: [choice, ...note].join(' ') },
    );
    out(r, () => console.log(`✓ Answered on ${r.repo}. The agent is resuming.`));
    break;
  }
  case 'request': {
    const [project, ...text] = args;
    if (!project || !text.length) throw usage();
    const r = await api('POST', '/requests', {
      project,
      text: text.join(' '),
      type: flags.type,
      priority: flags.priority,
    });
    out(r, () =>
      r.needs_project
        ? console.log(r.message)
        : console.log(`✓ ${r.id} ${r.state === 'queued' ? 'queued' : 'sent to the agent'}: ${r.issue_url}`),
    );
    break;
  }
  case 'requests': {
    const q = new URLSearchParams();
    if (args[0]) q.set('project', args[0]);
    if (flags.state) q.set('state', flags.state);
    else if (!flags.all) q.set('open', '1');
    out(await api('GET', `/requests?${q}`), (rs) => {
      if (!rs.length) return console.log('No requests.');
      for (const r of rs)
        console.log(
          `${r.id}  ${r.state.padEnd(9)} ${r.priority.padEnd(5)} ${short(r.repo).padEnd(20)} ${r.title}${r.pr_url ? `  ${r.pr_url}` : ''}`,
        );
    });
    break;
  }
  case 'show': {
    const r = await api('GET', `/requests/${args[0]}`);
    out(r, () => {
      console.log(
        `${r.id}  ${r.title}\n${r.repo} · ${r.type} · ${r.priority} · ${r.state}${r.size ? ` · ${r.size}` : ''}`,
      );
      if (r.issue_url) console.log(`issue: ${r.issue_url}`);
      if (r.pr_url) console.log(`PR:    ${r.pr_url}`);
      for (const q of r.open_questions)
        console.log(`❓ ${q.id}: ${q.question ?? q.title}  (pmo answer ${q.id} <choice>)`);
      for (const e of r.events)
        console.log(`  ${e.at.slice(0, 16).replace('T', ' ')}  ${e.kind}${e.detail ? `  ${e.detail}` : ''}`);
    });
    break;
  }
  case 'revise': {
    const [id, ...text] = args;
    if (!id || !text.length) throw usage();
    const r = await api('POST', `/requests/${id}/revise`, { text: text.join(' ') });
    out(r, () =>
      console.log(
        r.mode === 'new-request'
          ? `✓ Opened revision ${r.request.id}: ${r.request.issue_url}`
          : `✓ Sent to the agent on the ${r.mode === 'pr-comment' ? 'PR' : 'issue'}.`,
      ),
    );
    break;
  }
  case 'cancel': {
    const [id, ...reason] = args;
    out(await api('POST', `/requests/${id}/cancel`, { reason: reason.join(' ') || undefined }), () =>
      console.log(`✓ Cancelled ${id}.`),
    );
    break;
  }
  case 'bump': {
    const [id, priority] = args;
    out(await api('POST', `/requests/${id}/reprioritize`, { priority, position: 'top' }), (r) =>
      console.log(`✓ ${r.id} is ${r.priority}, top of the queue (${r.state}).`),
    );
    break;
  }
  case 'new': {
    const [name, ...idea] = args;
    if (!name || !idea.length) throw usage();
    const r = await api('POST', '/projects', {
      name,
      idea: idea.join(' '),
      private: !flags.public,
      autonomy: flags.gated ? 'gated' : 'owner',
    });
    out(r, () => console.log(`✓ Created ${r.url}. Kickoff request ${r.request.id} is running.`));
    break;
  }
  case 'sweep':
    out(await api('POST', '/sweep'), (r) => console.log(`✓ Swept ${r.repos} repos, ${r.newItems} new items.`));
    break;
  default:
    console.log(HELP);
}

function usage() {
  console.log(HELP);
  process.exit(2);
}
