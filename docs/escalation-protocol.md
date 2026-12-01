# Escalation protocol

project-hq surfaces only what an agent explicitly hands to the human, plus problems agents failed to fix. This page is the contract between agents and the inbox.

## Agent → human

| Label            | Use for                                                                                    | Body                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `human:decision` | A choice only the human can make: money, direction, irreversible data, security or privacy | `### Question`, `### Options` (`A: …`, `B: …`), `### Recommendation`, `### Default if no answer`, `### Deadline` (YYYY-MM-DD), `### Severity` (blocking, soon or fyi) |
| `human:action`   | Something only the human can do: an account, a secret, a device, a payment                 | `### What to do` (exact steps and links), `### Why it's needed`, `### Severity`                                                                                       |
| `human:review`   | A merge in a gated repo, or a `risk:high` change                                           | The PR itself                                                                                                                                                         |

- Use the issue forms (**Decision**, **Action**) or write the same `###` sections by hand. To ask about an existing issue or PR, post the sections as a comment there and add the label.
- **Batch.** Put related questions in one decision, not five.
- **Recommend.** Every decision has a recommendation, and a default when waiting is worse than a reasonable guess.
- **Keep working** on everything that doesn't depend on the answer.

## Human → agent

When the human answers from the UI, Slack, MCP or `pmo answer`, project-hq:

1. comments on the issue or PR:
   ```
   @claude **Decision:** B: GitHub OAuth

   <optional note>

   Answered by @you via project-hq (slack).
   ```
   Reviews post `**Approved** for merge.` (and add `pmo:approved`) or `**Changes requested.**`. Actions post `**Done.**`.
2. removes the `human:*` label. The `@claude` comment wakes the `pmo-agent` workflow, which runs Claude with the thread as context. (`agent:ready` is used only to start requests.)

The answer is in the thread, so it is part of the record.

## Deadlines and defaults

Once a day, open decisions past their deadline that have a default, and are not `blocking`, get the default applied automatically. The comment says it was applied automatically, and the digest reports it. Blocking decisions always wait for the human.

## What project-hq raises itself

These rule-based items need no label:

| Situation                                                      | First                         | Inbox when                                                 |
| -------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------- |
| CI red on the default branch for more than 1h                  | `pmo-task` dispatch: "fix CI" | 2 dispatched fixes didn't land                             |
| `pmo-agent` workflow failing twice in a row                    |                               | Immediately (usually an expired `CLAUDE_CODE_OAUTH_TOKEN`) |
| High or critical Dependabot alert                              | Dispatch                      | 2 attempts failed                                          |
| Gated repo: agent PR open more than 48h without `human:review` |                               | Review item                                                |
| No pushes for 21 days with open requests                       |                               | FYI decision: continue or park                             |
| `.pmo/status.md` older than 14 days on an active repo          | Dispatch a status refresh     |                                                            |

Dispatches are capped per repo per day (`budget.daily_agent_runs`). Parked projects get none.

## Severity and notifications

- **blocking**: notified immediately (Slack, Discord or webhook), even in quiet hours.
- **soon**: in the inbox and the daily digest.
- **fyi**: in the inbox and the digest, at the bottom.

Request milestones (the agent asked a question, ready for review, shipped) are posted as they happen. When a Slack bot token is configured, each request gets its own thread.
