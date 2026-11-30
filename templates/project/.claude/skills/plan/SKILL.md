---
name: plan
description: Write work/<id>/plan.md - files to change, steps, risks, verification - before building a large change.
---

`plan.md` lists:

- the files to change and why, reusing existing helpers;
- ordered steps, each small enough for one commit;
- risks and their mitigation;
- **verification**: the commands to run, plus what a screenshot or log must show.

Then build. Keep each PR reviewable (under about 400 changed lines where possible). Link the PR with `Closes #<issue>`.
