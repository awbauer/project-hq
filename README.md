# project-hq

**A personal project manager where agents do the work, and you only see what needs you.**

You have a pile of side projects, one GitHub repo each, mostly built by coding agents. project-hq:

- keeps a **portfolio** of them: health, phase, what's in flight, what's next;
- gives you **one inbox** of the few things that need you: decisions, actions only you can take, reviews, and problems agents failed to fix twice;
- lets you **request changes from anywhere**: the web UI, Claude (MCP), the `pmo` CLI, Slack or GitHub. You can track each request to "shipped" and revise it while it's in flight;
- **spins up a new project from an idea** in one step: a repo, an ADLC skeleton, agent workflows, and a kickoff agent already running;
- runs an **agentic development lifecycle (ADLC)** in every repo: intent → spec → plan → build → verify → release → operate, with agents owning the work between human gates.

It runs as one Cloudflare Worker (D1 + R2 + cron). Each project repo is driven by the [Claude Code GitHub Action](https://github.com/anthropics/claude-code-action).

```
 project repos (topic: pmo-managed)           project-hq Worker                         you
 AGENTS.md · .pmo/ · work/<id>/   ──webhooks──▶ rules → inbox · request queue ──Slack/Discord──▶
 pmo-agent workflow (Claude)      ◀─dispatch/── dispatcher · provisioner      ◀── UI · MCP · CLI · Slack
```

## How it keeps you out of the loop

1. **Agents escalate only through labels.** An agent that needs you opens or labels an issue:
   - `human:decision`: options, a recommendation, a default, and a deadline;
   - `human:action`;
   - `human:review`.

   Nothing else reaches your inbox. See [docs/escalation-protocol.md](docs/escalation-protocol.md).

2. **Agents first, humans last.** Red CI, security alerts and stale status are dispatched to the repo's agent. You hear about them only if the agent fails twice or needs a secret only you have.
3. **Answers flow back automatically.** Answer from the UI, Slack, MCP or the CLI, and project-hq comments `@claude **Decision:** B` on the issue, and the agent resumes.
4. **Defaults apply themselves.** A low-risk decision past its deadline takes the agent's default, and you get an FYI in the daily digest.
5. **Owner mode by default.** Agents merge and deploy their own PRs once the merge bar is met. They come to you only for money, irreversible data loss, security or privacy, big direction changes, or anything that needs your accounts. Per repo, `autonomy: gated` makes you the merger instead.

## Requesting work

| From     | How                                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web UI   | The ⌘K quick-add, or the request box on a project page. Screenshots are welcome.                                                                                        |
| Claude   | Use the `request_change`, `revise_request`, `get_request`, `list_inbox`, `answer_decision` and `create_project` tools. "Ask recipe-box to add a print view" just works. |
| Terminal | `pmo request recipe-box "add a print view" --priority now`; `pmo revise R-x7k2 "landscape too"`; `pmo inbox`; `pmo answer I-abc B`                                      |
| Slack    | `/pmo recipe-box add a print view`, or the "Send to project…" message shortcut. Each request gets a Slack thread.                                                       |
| GitHub   | The **Request** issue template in any managed repo.                                                                                                                     |

Each request becomes an issue the agent triages (small changes go straight to a PR; larger ones get an intent and spec first) and links to its PR. It moves through `queued → received → triaged → building → review → shipped`. Each project works on `wip_limit` requests at a time and queues the rest by priority. See [docs/requests.md](docs/requests.md).

## Set up (about 15 minutes)

You need a Cloudflare account (the free tier is fine), `gh` and `wrangler` logged in, and Node 22+.

```bash
git clone https://github.com/awbauer/project-hq && cd project-hq
npm install
npm run setup
```

`npm run setup` does the following, without asking for any IDs:

1. deploys the Worker;
2. creates the D1 database and R2 bucket;
3. creates a private GitHub App from a manifest (you click Create once);
4. stores every credential as a Worker secret;
5. writes `~/.config/pmo.json` for the CLI.

Then:

1. **Install the GitHub App** on the repos you want managed (setup opens the page).
2. **Give agents a Claude credential:** run `claude setup-token`, then `npx wrangler secret put CLAUDE_CODE_OAUTH_TOKEN`. project-hq copies it into new and onboarded repos. Also install the [Claude GitHub App](https://github.com/apps/claude).
3. **Opt repos in:** `gh repo edit you/repo --add-topic pmo-managed`. project-hq opens an onboarding PR that adds `.pmo/`, the agent workflows and issue templates (it never overwrites your files). After that merges, the repo's agent folds the escalation protocol into your existing `AGENTS.md`.
4. **Connect Claude:** `claude mcp add --transport http pmo https://<your-worker>/mcp --header "Authorization: Bearer <token>"`.
5. Optionally connect **Slack**: see [docs/setup.md](docs/setup.md#slack).

## Docs

- [docs/adlc.md](docs/adlc.md): the lifecycle, gates and artifacts
- [docs/escalation-protocol.md](docs/escalation-protocol.md): how agents ask, and how answers flow back
- [docs/requests.md](docs/requests.md): requests, revisions, the queue and every channel
- [docs/setup.md](docs/setup.md): setup, Slack, secrets, local development
- [docs/architecture.md](docs/architecture.md): components, data model, rules
- [docs/security.md](docs/security.md): what has access to what

## Develop

```bash
npm run dev     # wrangler dev with a local D1; add DEV_LOGIN=you to .dev.vars to skip sign-in
npm run seed    # fictional demo projects
npm test        # unit + integration tests (workerd, local D1, fake GitHub)
```

project-hq is itself `pmo-managed`: its own agent works from [AGENTS.md](AGENTS.md).

MIT licensed.
