-- Applied outside the agent: entered by hand, or found in email
ALTER TABLE applications ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0;

-- How far email has been read. The first pass goes back two months (src/email.ts).
CREATE TABLE mail_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  since INTEGER NOT NULL,
  imported INTEGER NOT NULL DEFAULT 0,
  -- More email was found than one run reads, so the next run follows right away
  behind INTEGER NOT NULL DEFAULT 1
);
