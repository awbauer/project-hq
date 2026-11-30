/** Labels project-hq and its agents use. Applied to new and onboarded repos. */
export const LABELS: { name: string; color: string; description: string }[] = [
  { name: 'agent:ready', color: '0e8a16', description: 'An agent should pick this up (project-hq / human answered)' },
  { name: 'agent:working', color: 'fbca04', description: 'An agent is working on this' },
  { name: 'agent:blocked', color: 'b60205', description: 'The agent is blocked' },
  { name: 'human:decision', color: 'd93f0b', description: 'Needs a decision from the human (surfaced in project-hq)' },
  { name: 'human:action', color: 'd93f0b', description: 'Needs the human to do something (surfaced in project-hq)' },
  { name: 'human:review', color: 'd93f0b', description: 'Needs human review before merge (surfaced in project-hq)' },
  { name: 'pmo:request', color: '1d76db', description: 'A request tracked by project-hq' },
  { name: 'pmo:queued', color: 'c5def5', description: 'Waiting for a free agent slot (WIP limit)' },
  { name: 'pmo:triaged', color: 'bfdadc', description: 'Agent has sized the request' },
  { name: 'pmo:intent', color: 'c5def5', description: 'An intent to be specced' },
  { name: 'pmo:approved', color: '0e8a16', description: 'Human approved; the agent may merge' },
  { name: 'pmo:onboarding', color: 'c5def5', description: 'Bringing this repo under project-hq' },
  { name: 'size:small', color: 'ededed', description: 'Small change: straight to a PR' },
  { name: 'size:large', color: 'ededed', description: 'Large change: intent + spec first' },
  { name: 'risk:high', color: 'b60205', description: 'Touches money, data deletion, auth or public exposure' },
  { name: 'type:feature', color: 'a2eeef', description: '' },
  { name: 'type:change', color: 'a2eeef', description: '' },
  { name: 'type:bug', color: 'd73a4a', description: '' },
  { name: 'type:revision', color: 'a2eeef', description: '' },
  { name: 'type:question', color: 'd876e3', description: '' },
  { name: 'priority:now', color: 'b60205', description: '' },
  { name: 'priority:next', color: 'fbca04', description: '' },
  { name: 'priority:later', color: 'ededed', description: '' },
];

export const HUMAN_LABELS = ['human:decision', 'human:action', 'human:review'] as const;
export type HumanLabel = (typeof HUMAN_LABELS)[number];
