-- Preserve the existing AUREX API's explicit 0/1 flags while using PostgreSQL.
ALTER TABLE app_users
  ALTER COLUMN active DROP DEFAULT,
  ALTER COLUMN email_verified DROP DEFAULT,
  ALTER COLUMN active TYPE smallint USING CASE WHEN active THEN 1 ELSE 0 END,
  ALTER COLUMN email_verified TYPE smallint USING CASE WHEN email_verified THEN 1 ELSE 0 END;
ALTER TABLE app_users ALTER COLUMN active SET DEFAULT 1;
ALTER TABLE app_users ALTER COLUMN email_verified SET DEFAULT 0;
ALTER TABLE app_users ADD CONSTRAINT app_users_active_flag_ck CHECK (active IN (0,1));
ALTER TABLE app_users ADD CONSTRAINT app_users_email_verified_flag_ck CHECK (email_verified IN (0,1));

ALTER TABLE ledger_accounts
  ALTER COLUMN is_active DROP DEFAULT,
  ALTER COLUMN is_active TYPE smallint USING CASE WHEN is_active THEN 1 ELSE 0 END;
ALTER TABLE ledger_accounts ALTER COLUMN is_active SET DEFAULT 1;
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_active_flag_ck CHECK (is_active IN (0,1));
