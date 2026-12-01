---
name: intent
description: Turn a request, idea, issue or message into work/<id>/intent.md in the requester's words. Use at the start of any non-trivial piece of work.
---

1. Pick the next free id in `work/` (4 digits) and a short slug: `work/<id>-<slug>/intent.md`.
2. Write, in the requester's words where possible:
   - **Want**: what they asked for.
   - **Why**: the problem it solves, and for whom.
   - **Done when**: 2–5 observable checks.
   - **Out of scope**.
   - **Open questions**: only those with no reasonable default. Give each a recommendation.
3. If open questions remain, use `/escalate` (one batched `human:decision`), then keep going on everything else.
4. Link the intent from the request issue.
