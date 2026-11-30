# AGENTS.md

Instructions for AI agents working on **project-hq** itself. `CLAUDE.md` imports this file. project-hq is `pmo-managed`, so it follows the same model it ships: see [docs/adlc.md](docs/adlc.md) and [docs/escalation-protocol.md](docs/escalation-protocol.md).

## What this repo is

A public, MIT-licensed, forkable Cloudflare Worker that orchestrates agent-run side projects (one repo each). Read [README.md](README.md) and [docs/architecture.md](docs/architecture.md) first.

## You own this repo (autonomy: owner)

Decide yourself: design, refactors, dependencies (well-maintained, permissive licences), UI copy and layout, bug fixes, backlog, additive migrations, and merging your own PRs once the merge bar is met.

Come to the human (via `human:decision` / `human:action`, never prose) only for:

- money;
- changes to the GitHub App permissions or the security model in docs/security.md;
- anything that would deploy to someone's account;
- big direction changes;
- breaking changes to the per-repo contract (labels, `.pmo/` format, escalation protocol, `pmo-task` payload), because other people's repos depend on it.

## Rules

1. **Public repo: never commit** real account IDs (Cloudflare, GitHub App IDs), secrets, private repo names, or anyone's personal data. Examples, tests and seed data use fictional projects (`demo/*`, `octo/app`).
2. `rules.ts`, `parse.ts` and the pure parts of `requests.ts` stay free of I/O, and have tests.
3. Migrations are additive and numbered. Never edit one that has shipped.
4. Every surface (UI, API, MCP, Slack) goes through `service.ts`. Don't fork behaviour per channel.
5. Changes to `templates/project/**` affect every new and onboarded repo. Say so in the PR, and keep them backwards compatible.

## Merge bar

1. `npm run typecheck`, `npm test` and `npm run format:check` pass (CI).
2. The `pmo-review` agent review is addressed.
3. You have read the full diff. UI changes have a screenshot from `npm run dev` + `npm run seed`.
4. Update docs when behaviour changes.

## Commands

```bash
npm run dev        # local Worker (DEV_LOGIN in .dev.vars skips sign-in)
npm run seed       # fictional demo data
npm test           # vitest in workerd: unit + integration with a fake GitHub
npm run typecheck
```
