# Architecture

One Cloudflare Worker (`worker/src/index.ts`):

| Piece           | File                                           | Notes                                                                                                                                                                                 |
| --------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub App auth | `github/app.ts`                                | RS256 App JWT with WebCrypto (accepts PKCS#1 or #8), cached installation tokens, a small REST client                                                                                  |
| Webhooks        | `github/webhooks.ts`                           | HMAC-verified. Updates items and requests as labels, PRs and comments change; syncs a repo after pushes and workflow runs.                                                            |
| Sweep           | `sweep.ts`                                     | Every 15 min: lists installed repos with the `pmo-managed` topic, reads `.pmo/*`, issues, Actions runs and Dependabot alerts, then reconciles                                         |
| Rules           | `rules.ts`                                     | **Pure** `evaluate(snapshot, history) → items + dispatches + health`. Unit-tested.                                                                                                    |
| Inbox           | `items.ts`                                     | Upsert by `dedupe_key`, auto-resolve when a signal clears, answer → GitHub write-back, deadline defaults                                                                              |
| Requests        | `requests.ts`                                  | Create (row + issue), queue with WIP limits (`pickToStart`), state machine (`nextState`), revise, cancel, reprioritize                                                                |
| Dispatcher      | `dispatch.ts`                                  | `repository_dispatch` `pmo-task` with a prompt; history for retry-then-escalate; daily budget                                                                                         |
| Provisioner     | `provision.ts`                                 | New repo as the signed-in user; template commit through the Git Data API; topic, labels, secret (libsodium sealed box), project-hq's bot written into `allowed_bots`; kickoff request |
| Onboarding      | `onboard.ts`                                   | Onboarding PR (never overwrites files), then an agent task to merge the protocol into the existing AGENTS.md                                                                          |
| Notifications   | `notify/`                                      | Slack (webhook or bot threads), Discord, generic webhook; blocking items immediately; daily digest; quiet hours                                                                       |
| Surfaces        | `ui/`, `api.ts`, `mcp.ts`, `slack/commands.ts` | All call `service.ts`, so behaviour is identical everywhere                                                                                                                           |
| Templates       | `templates/project/**`                         | Bundled at build time (`scripts/build-templates.mjs`). The single source for new repos and onboarding PRs.                                                                            |

## Data (D1, `migrations/`)

- `projects`: a cached view of each repo (config, status, CI, counts).
- `items`: the inbox.
- `requests` and `request_events`: work you asked for, and its history.
- `dispatches`: agent tasks sent.
- `events`: the audit log.
- `settings`, `sessions`.

GitHub is the source of truth for everything agents touch. D1 is a cache plus project-hq's own state (requests, answers, dispatch history).

## Crons

- `*/15 * * * *`: sweep.
- `0 13 * * *`: sweep, apply deadline defaults, send the digest.
