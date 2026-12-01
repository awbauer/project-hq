---
name: status
description: Refresh .pmo/status.md (health, phase, summary, next) from the repo's real state. Run in every work PR and when project-hq dispatches a status refresh.
---

Look at open issues and PRs, CI on the default branch, recent merges and the deploy (if any). Then update the frontmatter of `.pmo/status.md`:

- `health`: green (on track), yellow (degraded or waiting on the human), red (broken in production, or CI red on main).
- `phase`: intent, build, operate or parked.
- `summary`: one line, what the project is doing now.
- `next`: one line, the next thing an agent will do.
- `updated`: today's date.

Add one dated line to the log if something notable happened. Commit it in the current PR, or open a small `chore(status)` PR.
