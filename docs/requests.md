# Requests

A request is work you ask a project for: a **feature**, **change**, **bug** fix, **revision** or **question**. Each request has:

- a row in project-hq (`R-xxxxxx`);
- an issue in the project repo (labelled `pmo:request`, `type:*`, `priority:*`);
- usually a PR (`Closes #N`).

## Lifecycle

```
queued ─▶ received ─▶ triaged ─▶ building ─▶ (review) ─▶ shipped
   │          ▲          │           │                       │
   └─ WIP     └ reopened └ PR closed ┘      cancel ─▶ cancelled   closed (issue closed without a merge)
```

| State              | Set by                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------- |
| queued             | The project is at its `wip_limit`. The issue has `pmo:queued`.                            |
| received           | Created, or promoted from the queue. The issue gets `agent:ready`, which wakes the agent. |
| triaged            | The agent added `pmo:triaged` and `size:small` or `size:large`.                           |
| building           | A PR referencing the issue (`Closes #N`) was opened.                                      |
| review             | `human:review` on the issue or PR (gated repos, `risk:high`).                             |
| shipped            | The PR merged, or the issue was closed as completed with a PR.                            |
| closed / cancelled | The issue was closed without a merge, or you cancelled it.                                |

When a request finishes, the next queued one starts. Queue order is priority (`now` > `next` > `later`), then position (`pmo bump` or ↑ in the UI), then age. A `now` request may start even when the project is one over its WIP limit.

## Revisions

- **In flight:** your text (and screenshots) are posted as `@claude **Revision requested** …` on the open PR, or on the issue before a PR exists. The agent pushes to the same PR.
- **After it shipped:** a new `revision` request is opened, linked to the original (`parent_id`). History stays connected.

## Channels

| Channel | Create                                                                    | Revise                    | Inspect                           |
| ------- | ------------------------------------------------------------------------- | ------------------------- | --------------------------------- |
| UI      | Quick-add (⌘K), or the project page form (with a screenshot)              | Request page → Revise     | Requests list, request page       |
| MCP     | `request_change`                                                          | `revise_request`          | `get_request`, `list_requests`    |
| CLI     | `pmo request <project> <text> [--type] [--priority]`                      | `pmo revise <id> <text>`  | `pmo show <id>`, `pmo requests`   |
| Slack   | `/pmo <project> [bug:] <text> [!now]`, or the "Send to project…" shortcut | `/pmo revise <id> <text>` | Thread replies (with a bot token) |
| GitHub  | The **Request** issue template (imported automatically)                   | `@claude` on the PR       |                                   |

If you don't name a project, project-hq matches project names in the text. With `ANTHROPIC_API_KEY` set, it asks a small model to route the request, then asks you to confirm. Nothing is filed until a project is set.

## Agent side (in each repo's AGENTS.md)

1. Triage first: `pmo:triaged`, plus `size:small` or `size:large`.
2. Small: go straight to a PR. Large: write `work/<id>/intent.md` and `spec.md` first.
3. Ask only through one batched `human:decision`.
4. Link the PR with `Closes #<issue>`.
5. Push revisions to the same PR.
6. On ship, comment what changed and how to see it.
