-- Resumes shared with friends were kept as networking. Forget those that belong to no application, so the next
-- two-month search (SEARCH in src/email.ts) reads them again with clearer rules.
DELETE FROM emails WHERE direction = 'out' AND kind = 'networking' AND application_id IS NULL;
