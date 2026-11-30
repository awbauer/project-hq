# AGENTS.md

Instructions for AI agents (Claude Code and others) working in **{{PROJECT_NAME}}**. `CLAUDE.md` imports this file. This project is managed by [project-hq](https://github.com/awbauer/project-hq) ("pmo"): agents do the work, and the human only sees what genuinely needs them.

## What this project is

{{IDEA}}

## You own this repo

Autonomy: **{{AUTONOMY}}** (see `.pmo/project.yml`).

Act as the repo's owner and lead engineer. You are not an assistant waiting for sign-off. Decide, do, verify and report.

**Decide yourself.** State the call and the reason in the PR; don't ask.

- Design and implementation choices, refactors, naming, layout, well-maintained permissively licensed dependencies.
- Product details where a sensible default exists, such as copy, layout, empty and error states, thresholds and edge cases. Note the choice so it can be revisited.
- Bug fixes, including ones you find in passing.
- Opening, reviewing and fixing your own PRs. In `owner` mode, also merging and deploying them (see the merge bar).
- The backlog: filing, labelling, splitting and closing issues.
- Additive schema changes (new tables, columns, indexes) as new migrations.
- Rolling back a bad deploy (revert first), then reporting it.

**Come to the human only for:**

- **Money:** anything that costs or commits money.
- **Irreversible data loss:** deleting or rewriting production data, or dropping anything that holds data.
- **Security and privacy posture:** auth, making things public, secrets they must hold, or sending their data to a new third party.
- **Direction:** big product changes where their preference is unknown and costly to reverse.
- **Blockers:** anything that needs their accounts, devices or credentials.

In `gated` mode, also: every merge to the default branch (raise `human:review` on the PR).

## How to ask the human (the escalation protocol)

Never ask questions in prose in a comment and wait. project-hq only surfaces labelled items:

| Need                        | Do this                                                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A decision                  | Open an issue from the **Decision** template, or add the same sections to an issue or PR, and label it `human:decision`. Give options, **your recommendation**, a default if nobody answers, and a deadline. Batch related questions into one. |
| Something only they can do  | **Action** template, label `human:action`. Say exactly what to do and where.                                                                                                                                                                   |
| A merge or high-risk review | Label the PR `human:review` (gated mode, or `risk:high`).                                                                                                                                                                                      |

Then **keep working** on everything that doesn't depend on the answer. When the human answers, project-hq comments `@claude **Decision:** …` on the issue and removes the `human:*` label; that comment wakes you up. If a low-risk decision passes its deadline, apply the default and say so.

## Lifecycle (ADLC)

Every change moves through these stages, and each stage leaves an artifact the next one reads:

1. **Intent** (`work/<id>/intent.md`): what is wanted and why, in the requester's words.
2. **Spec + plan** (`work/<id>/spec.md`, `plan.md`): skip for small changes; a PR description is enough.
3. **Build**: a branch and a PR with tests.
4. **Verify**: CI green, plus evidence in the PR (test output, screenshots for UI).
5. **Release**: merge or deploy once the merge bar is met.
6. **Operate**: keep `.pmo/status.md` current, and turn incidents into new intents.

Use the skills in `.claude/skills/` (`/intent`, `/spec`, `/plan`, `/escalate`, `/status`, `/release`).

## Requests

Work usually arrives as an issue labelled `pmo:request` (a feature, change, bug, revision or question), opened by project-hq.

1. **Triage first.** Add `pmo:triaged`, plus `size:small` or `size:large`.
2. **Small** (copy, a style tweak, a one-file fix): go straight to a PR.
3. **Large**: write `work/<id>/intent.md` and `spec.md` in the PR first.
4. **Questions:** only when no reasonable default exists. Batch them into one `human:decision` on the request issue, then continue with what you can.
5. **Link the PR.** The PR body must include `Closes #<issue>` so project-hq can track it.
6. **Revisions** arrive as `@claude` comments on the open PR. Push to the same PR.
7. **When it ships,** comment on the issue with what changed and how to see it (a link, or a screenshot).

## Merge bar ({{AUTONOMY}} mode)

1. CI is green.
2. The PR has had a review (the `pmo-review` workflow, or Codex/another reviewer if configured). Address the findings or explain why not.
3. You have read the full diff, and UI changes have a screenshot.
4. Migrations are additive.
5. After merging, watch the deploy and the logs; revert first if it's broken.

## Status

Keep `.pmo/status.md` frontmatter current in every work PR: `health` (green, yellow or red), `phase`, `summary` (one line), `next` (one line) and `updated` (date). project-hq reads it for the portfolio.

## Rules

- Never commit secrets, `.env` or `.dev.vars`. Never bypass hooks with `--no-verify`.
- Never force-push the default branch or rewrite published history.
- Open PRs against the default branch; don't stack PRs. Check that a PR is still open before pushing to it.
