# The agentic development lifecycle (ADLC)

Every managed repo follows the same loop. Agents do the work between stages, and humans own a small set of gates. Each stage leaves an artifact in git that the next stage reads, so the history is the audit trail.

| Stage       | Artifact                                                      | Agent does                                                                                                     | Human gate                                                    |
| ----------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Intent**  | `work/<id>/intent.md`, or the request issue for small changes | Captures what is wanted and why, in the requester's words; lists "done when" checks                            | None in owner mode; you accept it in gated mode               |
| **Spec**    | `work/<id>/spec.md`                                           | Behaviour, edge cases, data changes, security and privacy impact, acceptance checks; challenges its own design | Only through a `human:decision`                               |
| **Plan**    | `work/<id>/plan.md`                                           | Files, steps, risks, how it will be verified                                                                   | None                                                          |
| **Build**   | A branch and a PR (`Closes #N`)                               | Implements in small, reviewable PRs, with tests                                                                | None                                                          |
| **Verify**  | CI, the `pmo-review` agent review, and evidence in the PR     | Makes CI green, addresses review, attaches screenshots or logs                                                 | `human:review` in gated mode or for `risk:high`               |
| **Release** | Merge and deploy                                              | Merges and deploys once the merge bar is met; watches logs; reverts first if broken                            | Money, irreversible data loss, security or privacy, direction |
| **Operate** | `.pmo/status.md`; incidents become new intents                | Fixes CI and dependencies, refreshes status, turns problems into new work                                      | Escalates only after repeated failure                         |

Small changes (copy, a style tweak, a one-file fix) skip intent, spec and plan: the request issue and the PR description are enough. The agent records its sizing with `size:small` or `size:large`.

## Principles

1. **Artifacts over memory.** Agents start fresh each run. Everything they need is in `AGENTS.md`, `.pmo/`, `work/` and the issue thread.
2. **Agents own the work; humans own the gates.** The charter in `AGENTS.md` lists exactly what needs the human. Everything else, the agent decides and records in the PR.
3. **Skills advise, hooks and CI enforce.** `.claude/skills/` (`/intent`, `/spec`, `/plan`, `/escalate`, `/status`, `/release`) guide the agent. `.claude/settings.json` hooks block `--no-verify`, force-pushes and direct pushes to the default branch, and CI is the merge gate.
4. **One way to ask.** Agents never ask questions in prose and wait. They raise `human:*` items with a recommendation and a default, then keep working on everything else. See [escalation-protocol.md](escalation-protocol.md).
5. **Agents first, humans last.** Operational problems go to the agent first. The human hears only when the agent fails twice or needs something only the human has.
6. **The loop closes.** Revisions, incidents and stale projects re-enter as requests or intents, never as side conversations.

## Autonomy levels (`.pmo/project.yml`)

- **`owner`** (default): agents merge and deploy their own PRs once the merge bar is met.
- **`gated`:** agents open PRs and label them `human:review`; you merge. Use it for repos with production data you care about, or a public audience.

## Per-repo files

```
AGENTS.md              the charter: what the agent decides, what needs the human, merge bar, escalation protocol
CLAUDE.md              imports AGENTS.md
.pmo/project.yml       autonomy, phase, stack, deploy URL, WIP limit, agent budget
.pmo/status.md         health / phase / summary / next / updated (frontmatter) + a dated log
work/<id>/             intent.md, spec.md, plan.md for larger work
.github/workflows/     pmo-agent.yml (Claude, woken by @claude / agent:ready / pmo-task), pmo-review.yml, ci.yml
.github/ISSUE_TEMPLATE request, decision, action, intent
.claude/               skills and safety hooks
```
