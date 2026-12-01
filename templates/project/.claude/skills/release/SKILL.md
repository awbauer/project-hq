---
name: release
description: Merge and deploy a PR when the merge bar in AGENTS.md is met (owner mode), or hand it to the human (gated mode).
---

1. Check the merge bar: CI green, review addressed, full diff read, screenshot for UI changes, additive migrations.
2. **Gated mode or `risk:high`:** label the PR `human:review`, and stop.
3. **Owner mode:**
   1. Run `gh pr merge <n> --squash --delete-branch`.
   2. Watch the deploy and the logs.
   3. If it's broken, revert first, then investigate.
4. Comment on the request issue: what changed, and how to see it (link or screenshot).
5. Update `.pmo/status.md`.
