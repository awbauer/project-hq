/**
 * Signals → inbox items and agent dispatches. Pure: no I/O, so it is easy to test and reason about.
 *
 * Principle: anything an agent can do is dispatched to the agent first. Only decisions, actions only the human
 * can take, gated reviews, and repeated agent failures reach the inbox.
 */
import { parseDecision, severityOf, type StatusFile } from './parse';
import { HUMAN_LABELS } from './labels';
import { hoursSince } from './util';

export interface SnapIssue {
  number: number;
  title: string;
  body: string | null;
  url: string;
  labels: string[];
  isPr: boolean;
  author: string;
  authorIsBot: boolean;
  createdAt: string;
  updatedAt: string;
  draft?: boolean;
}
export interface SnapRun {
  workflow: string; // workflow file path or name
  conclusion: string | null; // success | failure | cancelled | null (in progress)
  createdAt: string;
  url: string;
}
export interface SnapAlert {
  number: number;
  severity: string; // low | medium | high | critical
  summary: string;
  url: string;
}
export interface Snapshot {
  repo: string;
  autonomy: 'owner' | 'gated';
  defaultBranch: string;
  pushedAt: string | null;
  status: StatusFile;
  issues: SnapIssue[]; // open issues and PRs
  runs: SnapRun[]; // recent runs on the default branch, newest first
  alerts: SnapAlert[];
  openRequests: number;
}
export interface ItemDraft {
  dedupe_key: string;
  kind: 'decision' | 'action' | 'review' | 'alert';
  severity: 'blocking' | 'soon' | 'fyi';
  source: 'label' | 'rule';
  title: string;
  body?: string;
  url?: string;
  number?: number;
  options?: { key: string; label: string }[];
  recommendation?: string;
  default_choice?: string | null;
  deadline?: string | null;
}
export interface DispatchDraft {
  key: string;
  kind: 'ci-fix' | 'dependency' | 'status-refresh';
  prompt: string;
}
export interface DispatchHistory {
  /** Dispatches for this key in the last 7 days. */
  attempts: number;
  lastAt: string | null;
}
export interface RuleResult {
  items: ItemDraft[];
  dispatches: DispatchDraft[];
  ciState: 'success' | 'failure' | 'pending' | 'none';
  computedHealth: 'green' | 'yellow' | 'red';
}

export const AGENT_WORKFLOWS = /pmo-agent|pmo-review|claude/i;
export const MAX_AGENT_ATTEMPTS = 2;
const CI_GRACE_HOURS = 1;
const REDISPATCH_HOURS = 3;
const GATED_REVIEW_HOURS = 48;
const STALE_DAYS = 21;
const STATUS_STALE_DAYS = 14;

/** Latest completed-or-running run per workflow. */
function latestPerWorkflow(runs: SnapRun[]): SnapRun[] {
  const seen = new Map<string, SnapRun>();
  for (const r of runs) if (!seen.has(r.workflow)) seen.set(r.workflow, r);
  return [...seen.values()];
}

/** Inbox items for the human:* labels on one issue or PR. */
export function labelItems(r: string, issue: SnapIssue): ItemDraft[] {
  const items: ItemDraft[] = [];
  for (const label of HUMAN_LABELS) {
    if (!issue.labels.includes(label)) continue;
    const kind = label === 'human:decision' ? 'decision' : label === 'human:action' ? 'action' : 'review';
    const base: ItemDraft = {
      dedupe_key: `${r}#${issue.number}:${label}`,
      kind,
      severity: 'soon',
      source: 'label',
      title: issue.title,
      body: issue.body ?? undefined,
      url: issue.url,
      number: issue.number,
    };
    if (kind === 'decision') {
      const d = parseDecision(issue.body);
      base.severity = d.severity;
      base.options = d.options.length ? d.options : undefined;
      base.recommendation = d.recommendation || undefined;
      base.default_choice = d.defaultChoice;
      base.deadline = d.deadline;
      if (d.question) base.body = d.question;
    } else if (kind === 'action') {
      const m = (issue.body ?? '').match(/###\s*Severity\s*\n+\s*(\w+)/i);
      base.severity = severityOf(m?.[1]);
    }
    items.push(base);
  }
  return items;
}

export function evaluate(snap: Snapshot, history: (key: string) => DispatchHistory, at = Date.now()): RuleResult {
  const items: ItemDraft[] = [];
  const dispatches: DispatchDraft[] = [];
  const r = snap.repo;

  // 1. Agent-raised human:* labels. These are the main source of inbox items.
  for (const issue of snap.issues) items.push(...labelItems(r, issue));

  // 2. CI on the default branch: dispatch a fix first; escalate after repeated agent failures.
  const latest = latestPerWorkflow(snap.runs);
  const ciRuns = latest.filter((x) => !AGENT_WORKFLOWS.test(x.workflow));
  const failing = ciRuns.filter((x) => x.conclusion === 'failure');
  let ciState: RuleResult['ciState'] = 'none';
  if (ciRuns.length)
    ciState = failing.length ? 'failure' : ciRuns.some((x) => x.conclusion == null) ? 'pending' : 'success';
  for (const run of failing) {
    if (hoursSince(run.createdAt, at) < CI_GRACE_HOURS) continue;
    const key = `ci-red:${run.workflow}`;
    const h = history(key);
    if (h.attempts >= MAX_AGENT_ATTEMPTS) {
      items.push({
        dedupe_key: `${r}:${key}`,
        kind: 'alert',
        severity: 'blocking',
        source: 'rule',
        title: `CI is red on ${snap.defaultBranch} (${run.workflow}); ${h.attempts} agent fixes didn't land`,
        body: 'Agents tried to fix this and failed. Look at the run, then answer with guidance (sent to the agent) or dismiss.',
        url: run.url,
      });
    } else if (hoursSince(h.lastAt, at) >= REDISPATCH_HOURS) {
      dispatches.push({
        key,
        kind: 'ci-fix',
        prompt: `CI workflow "${run.workflow}" is failing on ${snap.defaultBranch}: ${run.url}\nFind the cause, fix it in a PR (link this run in the description), and follow the merge bar in AGENTS.md. If the fix needs something only the human can provide, raise human:action instead.`,
      });
    }
  }

  // 3. The agent itself failing repeatedly usually means a missing or expired secret: only the human can fix that.
  const agentRuns = snap.runs.filter((x) => /pmo-agent/i.test(x.workflow) && x.conclusion != null).slice(0, 3);
  if (agentRuns.length >= 2 && agentRuns.slice(0, 2).every((x) => x.conclusion === 'failure')) {
    items.push({
      dedupe_key: `${r}:agent-failing`,
      kind: 'action',
      severity: 'blocking',
      source: 'rule',
      title: 'The pmo-agent workflow keeps failing',
      body: 'The last runs of the agent failed. Usually CLAUDE_CODE_OAUTH_TOKEN is missing or expired (run `claude setup-token`, then set the repo secret), or the Claude GitHub App is not installed on this repo.',
      url: agentRuns[0]!.url,
    });
  }

  // 4. Gated repos: agent PRs waiting on the human without a human:review label (agents should add it; this is the backstop).
  if (snap.autonomy === 'gated') {
    for (const pr of snap.issues) {
      if (!pr.isPr || pr.draft || !pr.authorIsBot || pr.labels.some((l) => l.startsWith('human:'))) continue;
      if (hoursSince(pr.createdAt, at) < GATED_REVIEW_HOURS) continue;
      items.push({
        dedupe_key: `${r}#${pr.number}:gated-review`,
        kind: 'review',
        severity: 'soon',
        source: 'rule',
        title: pr.title,
        body: `Agent PR open for ${Math.floor(hoursSince(pr.createdAt, at) / 24)}d in a gated repo.`,
        url: pr.url,
        number: pr.number,
      });
    }
  }

  // 5. Security alerts: agent first, human if it keeps failing.
  for (const a of snap.alerts) {
    if (a.severity !== 'high' && a.severity !== 'critical') continue;
    const key = `dependabot:${a.number}`;
    const h = history(key);
    if (h.attempts >= MAX_AGENT_ATTEMPTS) {
      items.push({
        dedupe_key: `${r}:${key}`,
        kind: 'alert',
        severity: a.severity === 'critical' ? 'blocking' : 'soon',
        source: 'rule',
        title: `${a.severity} security alert unresolved: ${a.summary}`,
        url: a.url,
      });
    } else if (hoursSince(h.lastAt, at) >= 24) {
      dispatches.push({
        key,
        kind: 'dependency',
        prompt: `Dependabot ${a.severity} alert #${a.number}: ${a.summary} (${a.url}). Upgrade or patch the dependency in a PR and follow the merge bar. If it needs a breaking change with product impact, raise human:decision.`,
      });
    }
  }

  // 6. Stale project with open requests: ask whether to park it (digest-level).
  if (snap.openRequests > 0 && hoursSince(snap.pushedAt, at) > STALE_DAYS * 24) {
    items.push({
      dedupe_key: `${r}:stale`,
      kind: 'decision',
      severity: 'fyi',
      source: 'rule',
      title: `No activity for ${Math.floor(hoursSince(snap.pushedAt, at) / 24)} days, with ${snap.openRequests} open request(s)`,
      options: [
        { key: 'A', label: 'Continue: nudge the agent to pick the queue back up' },
        { key: 'B', label: 'Park the project (phase: parked)' },
      ],
      recommendation: 'A',
      default_choice: null,
    });
  }

  // 7. Status file freshness: the agent refreshes it.
  const statusAgeH = hoursSince(snap.status.updated, at);
  if (statusAgeH > STATUS_STALE_DAYS * 24 && hoursSince(snap.pushedAt, at) < STATUS_STALE_DAYS * 24) {
    const key = 'status-refresh';
    if (hoursSince(history(key).lastAt, at) >= 24) {
      dispatches.push({
        key,
        kind: 'status-refresh',
        prompt:
          'Refresh .pmo/status.md using the /status skill (health, phase, summary, next, updated), in a small chore(status) PR. Merge it per the merge bar.',
      });
    }
  }

  const blocking = items.some((i) => i.severity === 'blocking');
  const statusHealth = (snap.status.health ?? '').toLowerCase();
  const computedHealth: RuleResult['computedHealth'] =
    blocking || ciState === 'failure' || statusHealth === 'red'
      ? 'red'
      : items.length || statusHealth === 'yellow'
        ? 'yellow'
        : 'green';

  return { items, dispatches, ciState, computedHealth };
}
