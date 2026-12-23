-- Times are milliseconds since 1970. JSON is stored as text.

CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, updated_at INTEGER NOT NULL);

-- One row per recurring task: when it is next due, and who is running it now
CREATE TABLE tasks (name TEXT PRIMARY KEY, next_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0);
INSERT INTO tasks (name) VALUES ('discovery'), ('boards'), ('email'), ('apply'), ('api');

-- Company career boards the agent reads
CREATE TABLE sources (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  token TEXT NOT NULL,
  company TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  found_by TEXT NOT NULL DEFAULT 'user',
  last_ok_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (kind, token)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  external_id TEXT NOT NULL,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  remote INTEGER,
  salary_min INTEGER,
  salary_max INTEGER,
  url TEXT NOT NULL,
  description TEXT,
  fingerprint TEXT NOT NULL,
  -- new, scoring, filtered, needs_description, recommended, low_match, dismissed, applying, duplicate, closed
  status TEXT NOT NULL DEFAULT 'new',
  reason TEXT,
  score INTEGER,
  assessment TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  found_at INTEGER NOT NULL,
  scored_at INTEGER,
  UNIQUE (kind, external_id)
);
CREATE INDEX jobs_status ON jobs (status, priority DESC, score DESC);
CREATE INDEX jobs_fingerprint ON jobs (fingerprint);

CREATE TABLE resumes (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  file_name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size INTEGER NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE profile (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, confirmed_at INTEGER, updated_at INTEGER NOT NULL);

-- One application per job, ever: the UNIQUE job_id is the last guard against applying twice
CREATE TABLE applications (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(id),
  resume_id INTEGER REFERENCES resumes(id),
  -- queued, preparing, thinking, needs_input, awaiting_approval, approved, submitting, filled, manual, unverified,
  -- submitted, assessment, interview, offer, rejected, withdrawn, failed
  status TEXT NOT NULL DEFAULT 'queued',
  last_step TEXT,
  fields TEXT NOT NULL DEFAULT '[]',
  answers TEXT NOT NULL DEFAULT '{}',
  live INTEGER NOT NULL DEFAULT 0,
  approved_at INTEGER,
  -- Written just before the submit button is pressed. Once set, the agent never presses it again.
  submit_intent_at INTEGER,
  submitted_at INTEGER,
  screenshot_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX applications_status ON applications (status, next_attempt_at);

CREATE TABLE application_events (
  id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX application_events_app ON application_events (application_id, at);

-- Answers Alex has approved, reused on later forms. company is '' when it applies everywhere.
CREATE TABLE answers (
  id INTEGER PRIMARY KEY,
  question TEXT NOT NULL,
  question_key TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (question_key, company)
);

CREATE TABLE action_items (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  application_id INTEGER REFERENCES applications(id) ON DELETE CASCADE,
  email_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  -- Two open items never share a dedupe key
  dedupe TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  notified_at INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE UNIQUE INDEX action_items_open ON action_items (dedupe) WHERE status = 'open';

-- Only a summary of each email is kept. The email itself stays in Gmail.
CREATE TABLE emails (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT,
  confidence TEXT,
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  suggested_reply TEXT,
  created_at INTEGER NOT NULL
);

-- Work that needs Claude. A scheduled Claude task (or the Claude API, if switched on) claims these,
-- and src/thinking.ts checks and applies the answers. Waiting work is safe: nothing expires.
CREATE TABLE thinking (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  -- Emptied once the work is done, so email text and the like don't linger
  input TEXT NOT NULL,
  -- waiting, claimed, done, failed
  status TEXT NOT NULL DEFAULT 'waiting',
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE UNIQUE INDEX thinking_open ON thinking (kind, ref) WHERE status IN ('waiting', 'claimed');
CREATE INDEX thinking_status ON thinking (status, id);

-- OAuth tokens and webhook addresses, encrypted with MASTER_KEY
CREATE TABLE vault (name TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE oauth_states (state TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);

CREATE TABLE runs (
  id INTEGER PRIMARY KEY,
  task TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT,
  error TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX runs_started ON runs (started_at DESC);

-- Audit log. actor is 'agent' or the signed-in email.
CREATE TABLE activity (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL, detail TEXT, application_id INTEGER, level TEXT NOT NULL DEFAULT 'info');
CREATE INDEX activity_at ON activity (at DESC);
CREATE TRIGGER activity_no_update BEFORE UPDATE ON activity BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TRIGGER activity_no_delete BEFORE DELETE ON activity BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;

CREATE TABLE ai_usage (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, purpose TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL);
CREATE INDEX ai_usage_at ON ai_usage (at);
