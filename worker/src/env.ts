export interface Env {
  DB: D1Database;
  ATTACHMENTS: R2Bucket;
  PMO_TOPIC: string;
  ALLOWED_GITHUB_LOGINS: string;
  DIGEST_HOUR_UTC?: string;

  GITHUB_APP_ID?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Overridden in tests. */
  GITHUB_API?: string;

  SESSION_SECRET?: string;
  PMO_API_TOKEN?: string;
  /** Local development only: skip sign-in and act as this login. Never set in production. */
  DEV_LOGIN?: string;

  SLACK_WEBHOOK_URL?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_BOT_TOKEN?: string;
  SLACK_CHANNEL?: string;
  /** Comma-separated Slack user IDs allowed to use /pmo and buttons. Empty = anyone in the workspace. */
  SLACK_ALLOWED_USER_IDS?: string;
  DISCORD_WEBHOOK_URL?: string;
  NOTIFY_WEBHOOK_URL?: string;

  ANTHROPIC_API_KEY?: string;
  CLAUDE_CODE_OAUTH_TOKEN?: string;
}

export type Actor = { login: string; via: 'ui' | 'mcp' | 'cli' | 'slack' | 'github' | 'system' };
