import { TEMPLATE_FILES } from './generated/templates';

export interface TemplateVars {
  PROJECT_NAME: string;
  IDEA: string;
  AUTONOMY: 'owner' | 'gated';
  DATE: string;
  REPO: string;
  /** project-hq's bot login (`<app-slug>[bot]`), allowed to wake the agent. */
  PMO_BOT: string;
}

export function render(text: string, vars: TemplateVars) {
  return text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (k in vars ? String(vars[k as keyof TemplateVars]) : m));
}

/** Template files rendered for a repo. `skip` filters paths (e.g. AGENTS.md during onboarding). */
export function renderTemplate(
  vars: TemplateVars,
  skip: (path: string) => boolean = () => false,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(TEMPLATE_FILES)) if (!skip(path)) out[path] = render(text, vars);
  return out;
}

export function kickoffIntent(name: string, idea: string, date: string) {
  return `# Intent: ${name}\n\n_Captured ${date} by project-hq from the idea below._\n\n## Want\n\n${idea.trim()}\n\n## Why\n\n(The kickoff agent fills this in from the idea, and asks only if it can't infer it.)\n\n## Done when\n\n- A first usable version is deployed or runnable, with instructions in README.md.\n- CI runs real checks for the chosen stack.\n- .pmo/status.md reflects the real state.\n\n## Out of scope\n\n- Anything that costs money or needs new accounts, unless the human approves it (human:decision).\n`;
}
