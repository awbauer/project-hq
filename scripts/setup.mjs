#!/usr/bin/env node
/**
 * One-time setup with your local `wrangler` and `gh` logins:
 *   1. deploy the Worker (wrangler creates the D1 database and R2 bucket), apply migrations;
 *   2. create the GitHub App from a manifest (you click "Create" once in the browser);
 *   3. store every credential as a Worker secret; write ~/.config/pmo.json for the CLI;
 *   4. open the App's install page so you can pick repos.
 * Re-runnable: pass --skip-deploy or --skip-app to do only part of it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = new Set(process.argv.slice(2));
const sh = (cmd, a, opts = {}) =>
  execFileSync(cmd, a, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...opts });
const step = (s) => console.log(`\n\x1b[1m▸ ${s}\x1b[0m`);
const secret = (name, value) => {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', name], {
    input: value,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (r.status !== 0) throw new Error(`wrangler secret put ${name} failed: ${r.stderr}`);
  console.log(`  secret ${name} set`);
};
const open = (url) => spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore' });

step('Checking logins');
const login = JSON.parse(sh('gh', ['api', 'user'])).login;
console.log(`  GitHub: @${login}`);
sh('npx', ['wrangler', 'whoami']);

let url = process.env.PMO_URL;
if (!args.has('--skip-deploy')) {
  step('Deploying the Worker (creates D1 + R2 on first deploy)');
  sh('node', ['scripts/build-templates.mjs']);
  const out = sh('npx', ['wrangler', 'deploy']);
  url = out.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0] ?? url;
  console.log(`  ${url}`);
  step('Applying migrations');
  sh('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote']);
}
if (!url) throw new Error('Could not find the Worker URL; set PMO_URL and re-run with --skip-deploy.');

step('Core secrets');
secret('ALLOWED_GITHUB_LOGINS', login);
secret('SESSION_SECRET', randomBytes(32).toString('hex'));
const token = `pmo_${randomBytes(24).toString('hex')}`;
secret('PMO_API_TOKEN', token);
mkdirSync(join(homedir(), '.config'), { recursive: true });
writeFileSync(join(homedir(), '.config', 'pmo.json'), JSON.stringify({ url, token }, null, 2), { mode: 0o600 });
console.log('  CLI config written to ~/.config/pmo.json (mode 600)');

if (!args.has('--skip-app')) {
  step('Creating the GitHub App (click "Create GitHub App" in the browser)');
  const port = 3456;
  const manifest = {
    name: `project-hq-${login}`.slice(0, 34),
    url,
    hook_attributes: { url: `${url}/webhooks/github`, active: true },
    redirect_url: `http://localhost:${port}/callback`,
    callback_urls: [`${url}/auth/callback`],
    public: false,
    request_oauth_on_install: false,
    default_permissions: {
      metadata: 'read',
      contents: 'write',
      issues: 'write',
      pull_requests: 'write',
      actions: 'read',
      workflows: 'write',
      administration: 'write',
      secrets: 'write',
      actions_variables: 'write',
      dependabot_alerts: 'read',
      checks: 'read',
    },
    default_events: ['issues', 'issue_comment', 'pull_request', 'push', 'repository', 'workflow_run'],
  };
  const state = randomBytes(8).toString('hex');
  const conv = await new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const u = new URL(req.url, `http://localhost:${port}`);
      if (u.pathname === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          `<form id=f method=post action="https://github.com/settings/apps/new?state=${state}"><input type=hidden name=manifest value='${JSON.stringify(manifest).replace(/'/g, '&#39;')}'></form><script>f.submit()</script>`,
        );
      } else if (u.pathname === '/callback' && u.searchParams.get('state') === state) {
        try {
          const r = await fetch(`https://api.github.com/app-manifests/${u.searchParams.get('code')}/conversions`, {
            method: 'POST',
            headers: { Accept: 'application/vnd.github+json' },
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.message);
          res.end('project-hq: GitHub App created. You can close this tab and return to the terminal.');
          server.close();
          resolve(data);
        } catch (e) {
          res.end(`Failed: ${e.message}`);
          reject(e);
        }
      } else res.end('');
    });
    server.listen(port, () => open(`http://localhost:${port}/`));
  });
  secret('GITHUB_APP_ID', String(conv.id));
  secret('GITHUB_APP_SLUG', conv.slug);
  secret('GITHUB_APP_PRIVATE_KEY', conv.pem);
  secret('GITHUB_WEBHOOK_SECRET', conv.webhook_secret);
  secret('GITHUB_CLIENT_ID', conv.client_id);
  secret('GITHUB_CLIENT_SECRET', conv.client_secret);
  step('Install the App on the repos you want managed');
  open(`https://github.com/apps/${conv.slug}/installations/new`);
}

step('Done');
console.log(`
  UI:   ${url}   (sign in with GitHub)
  MCP:  claude mcp add --transport http pmo ${url}/mcp --header "Authorization: Bearer $(jq -r .token ~/.config/pmo.json)"
  CLI:  npx pmo status   (from this repo: node cli/pmo.mjs status)

Next:
  • Agents in your repos need a Claude credential:  claude setup-token  →  npx wrangler secret put CLAUDE_CODE_OAUTH_TOKEN
    (project-hq copies it into new and onboarded repos), and the Claude GitHub App: https://github.com/apps/claude
  • Add the topic "pmo-managed" to each repo you want managed (gh repo edit owner/repo --add-topic pmo-managed).
  • Optional: Slack (see docs/setup.md), ANTHROPIC_API_KEY for routing.
`);
