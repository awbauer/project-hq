import { parse as parseYaml } from 'yaml';

/** Split a markdown body into `### Heading` sections (GitHub issue forms render this way). */
export function sections(body: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!body) return out;
  const parts = body.split(/^###\s+/m);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n');
    const head = (nl === -1 ? part : part.slice(0, nl)).trim().toLowerCase();
    const text = (nl === -1 ? '' : part.slice(nl + 1)).trim();
    out[head] = text === '_No response_' ? '' : text;
  }
  return out;
}

export interface DecisionSpec {
  question: string;
  options: { key: string; label: string }[];
  recommendation: string;
  defaultChoice: string | null;
  deadline: string | null;
  severity: 'blocking' | 'soon' | 'fyi';
}

const SEVERITIES = ['blocking', 'soon', 'fyi'] as const;
export function severityOf(s: string | undefined): 'blocking' | 'soon' | 'fyi' {
  const v = (s ?? '').trim().toLowerCase().split(/\s/)[0] as (typeof SEVERITIES)[number];
  return SEVERITIES.includes(v) ? v : 'soon';
}

/** Parse "A: …" / "- B) …" / "1. …" lines into options. */
export function parseOptions(text: string): { key: string; label: string }[] {
  const opts: { key: string; label: string }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*[-*]\s*/, '').trim();
    if (!line) continue;
    const m = line.match(/^\**([A-Za-z]|\d{1,2})\**\s*[:.)\-–]\s*(.+)$/);
    if (m) opts.push({ key: m[1]!.toUpperCase(), label: m[2]!.trim() });
    else opts.push({ key: String.fromCharCode(65 + opts.length), label: line });
  }
  return opts.slice(0, 8);
}

export function parseDecision(body: string | null | undefined): DecisionSpec {
  const s = sections(body);
  const def = (s['default if no answer'] ?? s['default'] ?? '').trim();
  const deadline = (s['deadline'] ?? '').trim();
  return {
    question: s['question'] ?? '',
    options: parseOptions(s['options'] ?? ''),
    recommendation: s['recommendation'] ?? '',
    defaultChoice: def && !/^none\b/i.test(def) ? def.split(/[\s:.)]/)[0]!.toUpperCase() : null,
    deadline: /^\d{4}-\d{2}-\d{2}/.test(deadline) ? deadline.slice(0, 10) : null,
    severity: severityOf(s['severity']),
  };
}

export interface StatusFile {
  health?: string;
  phase?: string;
  summary?: string;
  next?: string;
  updated?: string;
}
export function parseFrontmatter(md: string | null): StatusFile {
  if (!md) return {};
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  try {
    const v = parseYaml(m[1]!);
    if (!v || typeof v !== 'object') return {};
    const o = v as Record<string, unknown>;
    const str = (x: unknown) => (x == null ? undefined : String(x));
    return {
      health: str(o.health),
      phase: str(o.phase),
      summary: str(o.summary),
      next: str(o.next),
      updated: str(o.updated),
    };
  } catch {
    return {};
  }
}

export interface ProjectConfig {
  autonomy: 'owner' | 'gated';
  phase?: string;
  stack?: string;
  deploy?: string;
  wip_limit: number;
  daily_agent_runs: number;
}
export function parseProjectYml(text: string | null): ProjectConfig | null {
  if (text == null) return null;
  let o: Record<string, any> = {};
  try {
    o = (parseYaml(text) as Record<string, any>) ?? {};
  } catch {
    o = {};
  }
  const n = (x: unknown, d: number) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.floor(Number(x)) : d);
  return {
    autonomy: o.autonomy === 'gated' ? 'gated' : 'owner',
    phase: o.phase ? String(o.phase) : undefined,
    stack: o.stack ? String(o.stack) : undefined,
    deploy: o.deploy ? String(o.deploy) : undefined,
    wip_limit: n(o.wip_limit, 1),
    daily_agent_runs: n(o.budget?.daily_agent_runs, 10),
  };
}

export const REQUEST_MARKER = /<!--\s*pmo-request:(R-[a-z0-9]+)\s*-->/;

/** Issue numbers a PR closes ("Closes #12", "fixes #3"). */
export function closingRefs(body: string | null | undefined): number[] {
  if (!body) return [];
  const out = new Set<number>();
  for (const m of body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi)) out.add(Number(m[1]));
  return [...out];
}
