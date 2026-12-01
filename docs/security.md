# Security

- **Who can use it:** the UI needs a GitHub sign-in by a login in `ALLOWED_GITHUB_LOGINS`. The API and MCP need `PMO_API_TOKEN`. Slack requests are signature-verified and can be limited to `SLACK_ALLOWED_USER_IDS`. You can also put the Worker behind Cloudflare Access.
- **Webhooks** are HMAC-verified (`GITHUB_WEBHOOK_SECRET`).
- **The GitHub App** sees only the repos you install it on, and manages only those with the `pmo-managed` topic.
- **Your GitHub user token** (used only to create repos) is encrypted at rest with AES-GCM, keyed from `SESSION_SECRET`.
- **Agent credentials** (`CLAUDE_CODE_OAUTH_TOKEN`) are written to repos only as encrypted Actions secrets.
- **Agents** run in GitHub Actions in each repo, with the permissions in `pmo-agent.yml`. The template's `.claude/settings.json` blocks `--no-verify`, force-pushes and direct pushes to the default branch. `allowed_bots` is limited to project-hq's own bot, written into the workflow when project-hq creates it.
- **Attachments** (screenshots on requests) are stored in R2 and served at unguessable URLs without auth, so GitHub can render them in issues. Don't attach anything secret.
- **This repo is public.** Account-specific IDs are never committed: wrangler provisions D1 and R2 by name, and every credential is a secret.
