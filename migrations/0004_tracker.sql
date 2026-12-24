-- The agent no longer applies to jobs. Applications it had started but never sent go back to being job recommendations.
UPDATE applications SET status = 'unverified' WHERE status = 'submitting' AND submit_intent_at IS NOT NULL;
UPDATE jobs SET status = 'recommended', reason = NULL WHERE id IN (
  SELECT job_id FROM applications WHERE submitted_at IS NULL AND submit_intent_at IS NULL AND by_hand = 0 AND status != 'withdrawn');
DELETE FROM applications WHERE submitted_at IS NULL AND submit_intent_at IS NULL AND by_hand = 0 AND status != 'withdrawn';
DELETE FROM thinking WHERE kind = 'answer';
DELETE FROM tasks WHERE name = 'apply';
INSERT INTO tasks (name) VALUES ('calendar'), ('cleanup');

-- What employers wrote is now shown as "waiting for your reply" and on the schedule instead
UPDATE action_items SET status = 'done' WHERE status = 'open' AND kind IN ('recruiter', 'interview', 'assessment', 'offer', 'question', 'approval', 'filled', 'manual', 'sign_in');

-- Kept until a job is rejected or goes quiet, then cleared (src/cleanup.ts)
ALTER TABLE applications ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE applications ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
ALTER TABLE applications ADD COLUMN cleared_at INTEGER;

-- in: sent to Alex. out: sent by Alex.
ALTER TABLE emails ADD COLUMN direction TEXT NOT NULL DEFAULT 'in';
ALTER TABLE emails ADD COLUMN recipient TEXT NOT NULL DEFAULT '';
-- The text, only for emails about an application
ALTER TABLE emails ADD COLUMN body TEXT;
ALTER TABLE emails ADD COLUMN needs_reply INTEGER NOT NULL DEFAULT 0;
-- The ID of an attached calendar invitation
ALTER TABLE emails ADD COLUMN invite TEXT;
-- 1: its text, people and dates still have to be collected
ALTER TABLE emails ADD COLUMN again INTEGER NOT NULL DEFAULT 0;
UPDATE emails SET again = 1 WHERE kind != 'unread' AND (application_id IN (SELECT id FROM applications WHERE status NOT IN ('rejected', 'withdrawn')) OR (application_id IS NULL AND kind IN ('interview', 'assessment', 'recruiter', 'offer')));
CREATE INDEX emails_thread ON emails (thread_id);
CREATE INDEX emails_application ON emails (application_id);
-- Whether the last two months of sent mail have been collected
ALTER TABLE mail_sync ADD COLUMN sent INTEGER NOT NULL DEFAULT 0;

CREATE TABLE contacts (
  -- Never reused, because a web search may still be under way for one that is gone
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  linkedin TEXT NOT NULL DEFAULT '',
  -- 1: the link was in an email. 0: found by a web search, so it may be someone else.
  linkedin_sure INTEGER NOT NULL DEFAULT 0,
  UNIQUE (application_id, name_key)
);

-- Interviews, calls and assessments named in email
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  -- interview, call, assessment, other
  what TEXT NOT NULL,
  title TEXT NOT NULL,
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  email_id TEXT,
  thread_id TEXT NOT NULL DEFAULT '',
  -- 1: the employer set the time. 0: the agent picks a free time before due_at.
  fixed INTEGER NOT NULL,
  starts_at INTEGER,
  ends_at INTEGER,
  opens_at INTEGER,
  due_at INTEGER,
  minutes INTEGER NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  invite TEXT,
  -- The sentence from the email that gives the date
  evidence TEXT NOT NULL DEFAULT '',
  -- open, done, cancelled
  status TEXT NOT NULL DEFAULT 'open',
  -- Empty: not on the calendar yet. 'none': kept off it, because Alex removed it there.
  calendar_id TEXT,
  -- 0: Alex or an invitation put it on the calendar, so the agent never changes it there
  calendar_own INTEGER NOT NULL DEFAULT 1,
  -- A calendar entry at the same time that Alex said is something else
  not_same TEXT NOT NULL DEFAULT '',
  -- 1: the calendar has to be brought up to date
  dirty INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX events_open ON events (status, starts_at);

CREATE TABLE calendar_sync (id INTEGER PRIMARY KEY CHECK (id = 1), granted INTEGER NOT NULL, last_ok_at INTEGER, last_error TEXT);

-- Job sites that can be searched as a whole, through the services they offer for it
INSERT INTO sources (kind, token, company, found_by, created_at) VALUES ('dice', 'search', 'Dice', 'site', 0), ('remotive', 'search', 'Remotive', 'site', 0);
