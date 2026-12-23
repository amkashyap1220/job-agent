-- One account per employer site, such as acme.wd5. The password and the sign-in cookies are in the vault, encrypted.
CREATE TABLE employer_accounts (
  id INTEGER PRIMARY KEY,
  host TEXT NOT NULL UNIQUE,
  company TEXT NOT NULL,
  email TEXT NOT NULL,
  -- The page to sign in from
  url TEXT NOT NULL,
  -- The browser window Alex signs in with, while one is open
  session_id TEXT,
  session_until INTEGER NOT NULL DEFAULT 0,
  signed_in_at INTEGER,
  created_at INTEGER NOT NULL
);

-- Verification links the agent has opened, as hashes, so none is opened twice
CREATE TABLE opened_links (url TEXT PRIMARY KEY, at INTEGER NOT NULL);
