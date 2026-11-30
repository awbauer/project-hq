import type { Item } from '../items';
import { options } from '../items';
import type { Request } from '../requests';
import { truncate } from '../util';

const SEV_EMOJI: Record<string, string> = {
  blocking: ':red_circle:',
  soon: ':large_orange_circle:',
  fyi: ':white_circle:',
};
const KIND_LABEL: Record<string, string> = { decision: 'Decision', action: 'Action', review: 'Review', alert: 'Alert' };

export function itemBlocks(item: Item, baseUrl?: string): unknown[] {
  const opts = options(item);
  const head = `${SEV_EMOJI[item.severity] ?? ''} *${KIND_LABEL[item.kind] ?? item.kind}* · \`${item.repo}\`\n*${item.url ? `<${item.url}|${escape(item.title)}>` : escape(item.title)}*`;
  const lines = [head];
  if (item.body) lines.push(escape(truncate(item.body, 600)));
  if (item.recommendation) lines.push(`_Recommendation:_ ${escape(truncate(item.recommendation, 300))}`);
  if (item.deadline)
    lines.push(`_Deadline:_ ${item.deadline}${item.default_choice ? ` (default ${item.default_choice})` : ''}`);
  const blocks: any[] = [{ type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } }];
  if (opts.length) {
    blocks.push({
      type: 'actions',
      block_id: `pmo_item:${item.id}`,
      elements: [
        ...opts.slice(0, 4).map((o) => ({
          type: 'button',
          text: { type: 'plain_text', text: truncate(`${o.key}: ${o.label}`, 75) },
          value: `${item.id}|${o.key}`,
          action_id: `pmo_answer_${o.key}`,
          ...(item.recommendation?.trim().toUpperCase().startsWith(o.key.toUpperCase()) ? { style: 'primary' } : {}),
        })),
        ...(baseUrl
          ? [
              {
                type: 'button',
                text: { type: 'plain_text', text: 'Open' },
                url: `${baseUrl}/item/${item.id}`,
                action_id: 'pmo_open',
              },
            ]
          : []),
      ],
    });
  }
  return blocks;
}

export function digestBlocks(
  items: Item[],
  counts: { shipped: Request[]; inFlight: number; queued: number },
  baseUrl?: string,
): unknown[] {
  const blocks: any[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `project-hq: ${items.length} item${items.length === 1 ? '' : 's'} need you` },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `${counts.inFlight} request(s) in flight · ${counts.queued} queued · ${counts.shipped.length} shipped since yesterday${baseUrl ? ` · <${baseUrl}|open inbox>` : ''}`,
        },
      ],
    },
  ];
  for (const it of items.slice(0, 15)) blocks.push(...itemBlocks(it, baseUrl), { type: 'divider' });
  if (counts.shipped.length)
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Shipped*\n${counts.shipped.map((r) => `• \`${r.repo}\` ${r.pr_url ? `<${r.pr_url}|${escape(r.title)}>` : escape(r.title)}`).join('\n')}`,
      },
    });
  return blocks;
}

export function requestText(r: Request, event: string): string {
  const link = r.pr_url ?? r.issue_url;
  return `${event} · \`${r.repo}\` · ${link ? `<${link}|${escape(r.title)}>` : escape(r.title)} (${r.id})`;
}

export function escape(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Verify a Slack request signature (v0). */
export async function verifySlack(
  secret: string,
  timestamp: string | null,
  body: string,
  signature: string | null,
  nowSec = Math.floor(Date.now() / 1000),
) {
  if (!timestamp || !signature) return false;
  if (Math.abs(nowSec - Number(timestamp)) > 300) return false;
  const { hmacHex, safeEqual } = await import('../util');
  return safeEqual(`v0=${await hmacHex(secret, `v0:${timestamp}:${body}`)}`, signature);
}
