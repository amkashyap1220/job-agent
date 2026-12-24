-- Look through the last two months once more, now with a wider search of sent mail. Emails already read are skipped.
UPDATE mail_sync SET sent = 0, behind = 1;
UPDATE tasks SET next_at = 0 WHERE name = 'email';
