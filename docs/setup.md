# Setup

## Quick path

```bash
npm install
npm run setup          # deploy, D1 + R2, GitHub App (one click), secrets, ~/.config/pmo.json
```

Re-run parts with `npm run setup -- --skip-deploy` (set `PMO_URL`) or `--skip-app`.

## Secrets

| Secret                                                       | Required               | What                                                                     |
| ------------------------------------------------------------ | ---------------------- | ------------------------------------------------------------------------ |
| `ALLOWED_GITHUB_LOGINS`                                      | yes                    | Comma-separated GitHub logins that may sign in                           |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` | yes                    | The App project-hq acts as                                               |
| `GITHUB_WEBHOOK_SECRET`                                      | yes                    | Verifies `/webhooks/github`                                              |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                   | yes                    | Sign-in (the App's user OAuth); also how "New idea" creates repos as you |
| `SESSION_SECRET`                                             | yes                    | Encrypts your GitHub user token at rest                                  |
| `PMO_API_TOKEN`                                              | yes                    | Bearer token for the CLI and MCP                                         |
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`             | for agents             | Copied into new and onboarded repos as an Actions secret                 |
| `SLACK_WEBHOOK_URL`                                          | optional               | Digest and alerts to one channel                                         |
| `SLACK_BOT_TOKEN` + `SLACK_CHANNEL`                          | optional               | Threads per request (instead of the webhook)                             |
| `SLACK_SIGNING_SECRET`                                       | optional               | `/pmo`, buttons, and the "Send to project" shortcut                      |
| `SLACK_ALLOWED_USER_IDS`                                     | recommended with Slack | Who may use `/pmo` and the buttons                                       |
| `DISCORD_WEBHOOK_URL`, `NOTIFY_WEBHOOK_URL`                  | optional               | More destinations                                                        |
| `ANTHROPIC_API_KEY`                                          | optional               | Routes requests that don't name a project                                |

Set any of them with `npx wrangler secret put NAME`.

## GitHub App permissions

- **Repository:** contents, issues, pull requests, workflows, administration and secrets: write. Actions, checks and Dependabot alerts (`vulnerability_alerts`): read.
- **Events:** issues, issue_comment, pull_request, push, repository, workflow_run.

Administration and secrets are what let "New idea" set up a repo completely, and onboarding add the agent credential. If you'd rather not grant them, remove them in the App settings, and set the topic and secret yourself.

## Each managed repo needs

- the project-hq App installed;
- the [Claude GitHub App](https://github.com/apps/claude) installed, so the agent can push, comment and merge;
- an Actions secret `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`), set automatically when project-hq has one;
- `allowed_bots: '<app-slug>[bot]'` in `pmo-agent.yml` and `pmo-review.yml`, written automatically. It lets project-hq's comments and labels wake the agent.

## Slack

1. Create a Slack app (api.slack.com/apps) in your workspace.
2. **Slash command:** `/pmo` → `https://<worker>/slack/commands`.
3. **Interactivity:** request URL `https://<worker>/slack/interactions`. Add a **message shortcut** with callback ID `pmo_send_to_project`, named "Send to project".
4. **Bot token scopes:** `chat:write` and `commands`. Install the app, invite it to a channel, then run:
   ```bash
   npx wrangler secret put SLACK_SIGNING_SECRET
   npx wrangler secret put SLACK_BOT_TOKEN
   npx wrangler secret put SLACK_CHANNEL          # channel ID, e.g. C0123…
   npx wrangler secret put SLACK_ALLOWED_USER_IDS # your member ID, e.g. U0123…
   ```
   With only an incoming webhook (`SLACK_WEBHOOK_URL`), you get the digest and alerts but no threads or commands.

## Claude (MCP)

```bash
claude mcp add --transport http pmo https://<worker>/mcp --header "Authorization: Bearer <PMO_API_TOKEN>"
```

## Local development

```bash
printf 'DEV_LOGIN=you\nALLOWED_GITHUB_LOGINS=you\nPMO_API_TOKEN=dev-token\n' > .dev.vars
npm run dev && npm run seed
```

`DEV_LOGIN` skips sign-in. Never set it in production.
