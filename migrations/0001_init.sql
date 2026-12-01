-- project-hq schema. Additive changes only: add new numbered migrations, never edit this one once applied.

CREATE TABLE projects (
  repo TEXT PRIMARY KEY,                 -- owner/name
  name TEXT NOT NULL,
  description TEXT,
  html_url TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  default_branch TEXT NOT NULL DEFAULT 'main',
  installation_id INTEGER,
  autonomy TEXT NOT NULL DEFAULT 'owner', -- owner | gated
  phase TEXT,
  stack TEXT,
  deploy_url TEXT,
  wip_limit INTEGER NOT NULL DEFAULT 1,
  daily_agent_runs INTEGER NOT NULL DEFAULT 10,
  onboarded INTEGER NOT NULL DEFAULT 0,  -- has .pmo/project.yml
  health TEXT,                            -- green | yellow | red (from .pmo/status.md)
  computed_health TEXT,                   -- from signals
  summary TEXT,
  next TEXT,
  status_updated TEXT,
  pushed_at TEXT,
  ci_state TEXT,                          -- success | failure | pending | none
  open_prs INTEGER NOT NULL DEFAULT 0,
  open_issues INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Inbox: only things that need the human.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  repo TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- decision | action | review | alert
  severity TEXT NOT NULL DEFAULT 'soon',  -- blocking | soon | fyi
  source TEXT NOT NULL,                   -- label | rule
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  number INTEGER,                         -- issue/PR number
  options_json TEXT,                      -- [{key, label}]
  recommendation TEXT,
  default_choice TEXT,
  deadline TEXT,
  request_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',    -- open | snoozed | resolved | dismissed
  snoozed_until TEXT,
  resolution TEXT,
  notified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT
);
CREATE INDEX items_open ON items(status, severity);
CREATE INDEX items_repo ON items(repo, status);

-- Work the human asked for.
CREATE TABLE requests (
  id TEXT PRIMARY KEY,                    -- R-xxxxxx
  repo TEXT NOT NULL,
  type TEXT NOT NULL,                     -- feature | change | bug | revision | question
  priority TEXT NOT NULL DEFAULT 'next',  -- now | next | later
  state TEXT NOT NULL,                    -- queued | received | triaged | building | review | shipped | closed | cancelled
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  attachments_json TEXT,
  parent_id TEXT,
  size TEXT,                              -- small | large
  issue_number INTEGER,
  issue_url TEXT,
  pr_number INTEGER,
  pr_url TEXT,
  ci_state TEXT,
  preview_url TEXT,
  position REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,                   -- ui | mcp | cli | slack | github | email
  created_by TEXT,
  slack_ts TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  shipped_at TEXT
);
CREATE INDEX requests_repo ON requests(repo, state);
CREATE UNIQUE INDEX requests_issue ON requests(repo, issue_number);

CREATE TABLE request_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX request_events_req ON request_events(request_id, id);

-- Agent tasks project-hq sent (rule-driven: CI fixes, status refreshes, onboarding).
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  key TEXT NOT NULL,                      -- rule key, e.g. ci-red:main
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX dispatches_key ON dispatches(repo, key, created_at);

-- Audit log of everything project-hq did.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT,
  kind TEXT NOT NULL,
  detail TEXT,
  actor TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  user_token_enc TEXT,                    -- GitHub App user token, AES-GCM with SESSION_SECRET
  refresh_token_enc TEXT,
  token_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
