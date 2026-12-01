import { describe, expect, it } from 'vitest';
import { evaluate, MAX_AGENT_ATTEMPTS, type DispatchHistory, type Snapshot, type SnapIssue } from '../src/rules';
import { nextState, pickToStart, type Request } from '../src/requests';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const h = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const none = (): DispatchHistory => ({ attempts: 0, lastAt: null });

function snap(p: Partial<Snapshot> = {}): Snapshot {
  return {
    repo: 'o/r',
    autonomy: 'owner',
    defaultBranch: 'main',
    pushedAt: h(1),
    status: { health: 'green', updated: h(24).slice(0, 10) },
    issues: [],
    runs: [],
    alerts: [],
    openRequests: 0,
    ...p,
  };
}
function issue(p: Partial<SnapIssue>): SnapIssue {
  return {
    number: 1,
    title: 't',
    body: '',
    url: 'https://github.com/o/r/issues/1',
    labels: [],
    isPr: false,
    author: 'a',
    authorIsBot: false,
    createdAt: h(1),
    updatedAt: h(1),
    ...p,
  };
}

describe('evaluate', () => {
  it('turns human:* labels into items', () => {
    const r = evaluate(
      snap({
        issues: [
          issue({
            number: 3,
            labels: ['human:decision'],
            body: '### Question\n\nPick\n\n### Options\n\nA: x\nB: y\n\n### Recommendation\n\nB\n\n### Severity\n\nblocking',
          }),
          issue({ number: 4, labels: ['human:action'], body: '### What to do\n\nAdd a key\n\n### Severity\n\nfyi' }),
          issue({ number: 5, isPr: true, labels: ['human:review'] }),
        ],
      }),
      none,
      NOW,
    );
    expect(r.items.map((i) => [i.kind, i.severity, i.dedupe_key])).toEqual([
      ['decision', 'blocking', 'o/r#3:human:decision'],
      ['action', 'fyi', 'o/r#4:human:action'],
      ['review', 'soon', 'o/r#5:human:review'],
    ]);
    expect(r.items[0]!.options).toHaveLength(2);
    expect(r.computedHealth).toBe('red');
  });

  it('dispatches a CI fix first, waits, then escalates after repeated failures', () => {
    const runs = [{ workflow: 'ci.yml', conclusion: 'failure', createdAt: h(2), url: 'u' }];
    const first = evaluate(snap({ runs }), none, NOW);
    expect(first.items).toEqual([]);
    expect(first.dispatches.map((d) => d.key)).toEqual(['ci-red:ci.yml']);
    expect(first.ciState).toBe('failure');

    const recent = evaluate(snap({ runs }), () => ({ attempts: 1, lastAt: h(1) }), NOW);
    expect(recent.dispatches).toEqual([]); // within the redispatch window

    const exhausted = evaluate(snap({ runs }), () => ({ attempts: MAX_AGENT_ATTEMPTS, lastAt: h(5) }), NOW);
    expect(exhausted.dispatches).toEqual([]);
    expect(exhausted.items[0]).toMatchObject({ kind: 'alert', severity: 'blocking', dedupe_key: 'o/r:ci-red:ci.yml' });
  });

  it('gives CI a grace period and only looks at the latest run per workflow', () => {
    expect(
      evaluate(snap({ runs: [{ workflow: 'ci.yml', conclusion: 'failure', createdAt: h(0.2), url: 'u' }] }), none, NOW)
        .dispatches,
    ).toEqual([]);
    const fixed = evaluate(
      snap({
        runs: [
          { workflow: 'ci.yml', conclusion: 'success', createdAt: h(1), url: 'u' },
          { workflow: 'ci.yml', conclusion: 'failure', createdAt: h(5), url: 'u' },
        ],
      }),
      none,
      NOW,
    );
    expect(fixed.ciState).toBe('success');
    expect(fixed.dispatches).toEqual([]);
  });

  it('ignores agent workflows for CI but flags a repeatedly failing agent as a human action', () => {
    const r = evaluate(
      snap({
        runs: [
          { workflow: 'pmo-agent.yml', conclusion: 'failure', createdAt: h(1), url: 'u1' },
          { workflow: 'pmo-agent.yml', conclusion: 'failure', createdAt: h(3), url: 'u2' },
        ],
      }),
      none,
      NOW,
    );
    expect(r.ciState).toBe('none');
    expect(r.items).toEqual([expect.objectContaining({ kind: 'action', dedupe_key: 'o/r:agent-failing', url: 'u1' })]);
  });

  it('backstops gated repos with old agent PRs', () => {
    const pr = issue({ number: 9, isPr: true, authorIsBot: true, createdAt: h(50) });
    expect(evaluate(snap({ autonomy: 'gated', issues: [pr] }), none, NOW).items[0]).toMatchObject({
      kind: 'review',
      number: 9,
    });
    expect(evaluate(snap({ autonomy: 'owner', issues: [pr] }), none, NOW).items).toEqual([]);
  });

  it('asks to park stale projects with open requests, and refreshes stale status', () => {
    const stale = evaluate(snap({ pushedAt: h(24 * 30), openRequests: 2 }), none, NOW);
    expect(stale.items[0]).toMatchObject({ kind: 'decision', severity: 'fyi', dedupe_key: 'o/r:stale' });
    const oldStatus = evaluate(snap({ status: { updated: h(24 * 20) } }), none, NOW);
    expect(oldStatus.dispatches.map((d) => d.kind)).toEqual(['status-refresh']);
  });

  it('dispatches high security alerts', () => {
    const r = evaluate(
      snap({
        alerts: [
          { number: 2, severity: 'high', summary: 'x', url: 'u' },
          { number: 3, severity: 'low', summary: 'y', url: 'u' },
        ],
      }),
      none,
      NOW,
    );
    expect(r.dispatches.map((d) => d.key)).toEqual(['dependabot:2']);
  });
});

const req = (p: Partial<Request>): Request =>
  ({
    id: 'R',
    repo: 'o/r',
    type: 'feature',
    priority: 'next',
    state: 'queued',
    title: '',
    body: '',
    position: 0,
    created_at: '2026-11-01',
    ...p,
  }) as Request;

describe('request queue', () => {
  it('starts by priority, then position, then age, within the WIP limit', () => {
    const q = [
      req({ id: 'late', priority: 'later' }),
      req({ id: 'b', position: 2 }),
      req({ id: 'a', position: 1 }),
      req({ id: 'urgent', priority: 'now', position: 9 }),
    ];
    expect(pickToStart(q, 0, 2).map((r) => r.id)).toEqual(['urgent', 'a']);
    expect(pickToStart(q, 1, 1).map((r) => r.id)).toEqual(['urgent']); // `now` may exceed WIP by one
    expect(pickToStart(q, 2, 1)).toEqual([]);
  });
  it('moves through states from GitHub events and never leaves a done state backwards', () => {
    expect(nextState('received', { kind: 'triaged' })).toBe('triaged');
    expect(nextState('triaged', { kind: 'pr_opened' })).toBe('building');
    expect(nextState('building', { kind: 'review_requested' })).toBe('review');
    expect(nextState('review', { kind: 'pr_merged' })).toBe('shipped');
    expect(nextState('shipped', { kind: 'pr_opened' })).toBe('shipped');
    expect(nextState('building', { kind: 'pr_closed_unmerged' })).toBe('triaged');
    expect(nextState('building', { kind: 'issue_closed', completed: false })).toBe('closed');
    expect(nextState('cancelled', { kind: 'pr_merged' })).toBe('cancelled');
    expect(nextState('closed', { kind: 'issue_reopened' })).toBe('received');
  });
});
