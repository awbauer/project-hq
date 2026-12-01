import { describe, expect, it } from 'vitest';
import { closingRefs, parseDecision, parseFrontmatter, parseOptions, parseProjectYml } from '../src/parse';
import { guessAutonomy } from '../src/onboard';
import { parseCommand } from '../src/slack/commands';
import { render, renderTemplate } from '../src/templates';

const FORM = `### Question

Which database should we use? Blocks the data layer.

### Options

A: D1 (free, simple)
B: Postgres on Neon (paid above free tier)

### Recommendation

A, because it's free and fits the size.

### Default if no answer

A

### Deadline

2026-12-05

### Severity

blocking`;

describe('parseDecision', () => {
  it('reads the issue form', () => {
    const d = parseDecision(FORM);
    expect(d.question).toMatch(/Which database/);
    expect(d.options).toEqual([
      { key: 'A', label: 'D1 (free, simple)' },
      { key: 'B', label: 'Postgres on Neon (paid above free tier)' },
    ]);
    expect(d.recommendation).toMatch(/^A, because/);
    expect(d.defaultChoice).toBe('A');
    expect(d.deadline).toBe('2026-12-05');
    expect(d.severity).toBe('blocking');
  });
  it('handles missing sections and "none" defaults', () => {
    const d = parseDecision(
      '### Question\n\nShip it?\n\n### Default if no answer\n\nnone - must wait\n\n### Deadline\n\n_No response_',
    );
    expect(d.options).toEqual([]);
    expect(d.defaultChoice).toBeNull();
    expect(d.deadline).toBeNull();
    expect(d.severity).toBe('soon');
  });
  it('parses varied option styles', () => {
    expect(parseOptions('- **A**) one\n- B. two\n3: three\nplain')).toEqual([
      { key: 'A', label: 'one' },
      { key: 'B', label: 'two' },
      { key: '3', label: 'three' },
      { key: 'D', label: 'plain' },
    ]);
  });
});

describe('files', () => {
  it('reads status frontmatter', () => {
    expect(
      parseFrontmatter('---\nhealth: yellow\nphase: build\nsummary: Doing X\nupdated: 2026-11-30\n---\n# log'),
    ).toEqual({
      health: 'yellow',
      phase: 'build',
      summary: 'Doing X',
      next: undefined,
      updated: '2026-11-30',
    });
    expect(parseFrontmatter('no frontmatter')).toEqual({});
  });
  it('reads project.yml with defaults', () => {
    expect(parseProjectYml(null)).toBeNull();
    expect(parseProjectYml('autonomy: gated\nwip_limit: 2\nbudget:\n  daily_agent_runs: 4')).toMatchObject({
      autonomy: 'gated',
      wip_limit: 2,
      daily_agent_runs: 4,
    });
    expect(parseProjectYml(': bad yaml [')).toMatchObject({ autonomy: 'owner', wip_limit: 1, daily_agent_runs: 10 });
  });
  it('finds closing refs', () => {
    expect(closingRefs('Closes #12. Also fixes #3 and resolves: #7; mentions #9')).toEqual([12, 3, 7]);
  });
  it('renders template vars and leaves unknown ones', () => {
    expect(
      render('{{PROJECT_NAME}} {{NOPE}}', {
        PROJECT_NAME: 'x',
        IDEA: '',
        AUTONOMY: 'owner',
        DATE: '',
        REPO: '',
        PMO_BOT: '',
      }),
    ).toBe('x {{NOPE}}');
  });
});

describe('templates', () => {
  it("writes project-hq's bot into the agent workflows so its comments can wake the agent", () => {
    const files = renderTemplate({
      PROJECT_NAME: 'x',
      IDEA: 'i',
      AUTONOMY: 'gated',
      DATE: '2026-11-30',
      REPO: 'o/x',
      PMO_BOT: 'pmo-app[bot]',
    });
    expect(files['.github/workflows/pmo-agent.yml']).toContain("allowed_bots: 'pmo-app[bot]'");
    expect(files['.github/workflows/pmo-review.yml']).toContain("allowed_bots: 'pmo-app[bot]'");
    expect(Object.values(files).join('\n')).not.toMatch(/\{\{[A-Z_]+\}\}/);
  });
});

describe('guessAutonomy', () => {
  it('is gated when the charter asks before merging', () => {
    expect(guessAutonomy("## Actions that need the owner's explicit OK\n- Merging PRs, force-pushing")).toBe('gated');
  });
  it('is owner for owner charters or none', () => {
    expect(
      guessAutonomy("## You own this repo\nAct as the repo's owner. Ask first only for money. Merging is yours."),
    ).toBe('owner');
    expect(guessAutonomy(null)).toBe('owner');
  });
});

describe('slack /pmo parsing', () => {
  it('parses requests with priority and type', () => {
    expect(parseCommand('recipe-box bug: totals off by one !now')).toEqual({
      cmd: 'request',
      project: 'recipe-box',
      text: 'totals off by one',
      priority: 'now',
      type: 'bug',
    });
    expect(parseCommand('revise R-abc123 bigger button')).toEqual({
      cmd: 'revise',
      id: 'R-abc123',
      text: 'bigger button',
    });
    expect(parseCommand('new my-idea A tool that does X')).toEqual({
      cmd: 'new',
      name: 'my-idea',
      idea: 'A tool that does X',
    });
    expect(parseCommand('')).toEqual({ cmd: 'help' });
    expect(parseCommand('inbox')).toEqual({ cmd: 'inbox' });
  });
});
