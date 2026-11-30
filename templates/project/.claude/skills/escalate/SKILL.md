---
name: escalate
description: Ask the human for a decision or action via project-hq. The only way to involve the human - never ask in prose and wait.
---

Escalate only for the cases in AGENTS.md: money, irreversible data loss, security or privacy, direction, blockers needing their accounts, and merges in gated mode.

**Decision.** Run `gh issue create --label human:decision --title "Decision: <short question>"` with this body:

```
### Question
<one sentence; say what is blocked>

### Options
A: …
B: …

### Recommendation
A, because …

### Default if no answer
A   (or "none" if it must wait)

### Deadline
YYYY-MM-DD

### Severity
soon   (blocking | soon | fyi)
```

If the question is about an existing issue or PR, add these sections as a comment there and add the `human:decision` label to it instead.

**Action** (something only they can do): add the `human:action` label, list the exact steps with links, and say why.

Then continue with everything that doesn't depend on it. You'll be woken by project-hq's `@claude **Decision:** …` comment.
