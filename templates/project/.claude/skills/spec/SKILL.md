---
name: spec
description: Write work/<id>/spec.md from an intent - behaviour, edge cases, data, acceptance checks - then challenge it. Skip for small changes.
---

1. Read `intent.md` and the code it touches.
2. Write `spec.md`:
   - **Behaviour**: user-visible.
   - **Edge and error cases**.
   - **Data and schema changes**: additive only, unless a human decided otherwise.
   - **Security and privacy impact**.
   - **Acceptance checks**: map each "done when" to a test or a screenshot.
3. Challenge it. List the three ways it most likely fails, and fix the spec.
4. If it touches money, data deletion, auth, or making something public, label the issue `risk:high`.
