/** Optional LLM routing: guess which project a free-text request is for. Falls back to name matching. */
import type { Env } from './env';
import { listProjects } from './projects';

export async function guessProject(
  env: Env,
  text: string,
): Promise<{ repo: string; confidence: 'high' | 'low' } | null> {
  const projects = await listProjects(env.DB);
  if (!projects.length) return null;
  const lower = text.toLowerCase();
  const named = projects.filter((p) => lower.includes(p.name.toLowerCase()));
  if (named.length === 1) return { repo: named[0]!.repo, confidence: 'high' };
  if (!env.ANTHROPIC_API_KEY) return null;
  const catalog = projects
    .map((p) => `- ${p.repo}: ${p.description ?? ''} ${p.summary ? `(now: ${p.summary})` : ''}`)
    .join('\n');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-5-5',
      max_tokens: 50,
      messages: [
        {
          role: 'user',
          content: `Projects:\n${catalog}\n\nRequest: """${text.slice(0, 2000)}"""\n\nReply with only the repo (owner/name) this request is for, or NONE.`,
        },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { content?: { text?: string }[] };
  const answer = data.content?.[0]?.text?.trim() ?? '';
  const hit = projects.find((p) => answer.includes(p.repo));
  return hit ? { repo: hit.repo, confidence: 'low' } : null;
}
