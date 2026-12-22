-- Self-service, tenant-scoped migration staging. Source rows are retained for audit;
-- business records are created only after an administrator explicitly approves a batch.
CREATE TABLE IF NOT EXISTS migration_batches (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  source_system text NOT NULL CHECK(length(source_system) BETWEEN 1 AND 80),
  entity_type text NOT NULL CHECK(entity_type IN ('sales_leads','sales_accounts','hr_employees')),
  file_name text NOT NULL CHECK(length(file_name) BETWEEN 1 AND 180),
  status text NOT NULL DEFAULT 'review' CHECK(status IN ('review','imported','cancelled')),
  total_rows integer NOT NULL CHECK(total_rows BETWEEN 1 AND 5000),
  valid_rows integer NOT NULL DEFAULT 0,
  invalid_rows integer NOT NULL DEFAULT 0,
  imported_rows integer NOT NULL DEFAULT 0,
  mapping_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_migration_batches_company_created ON migration_batches(company_id,created_at DESC);
CREATE TABLE IF NOT EXISTS migration_batch_rows (
  id text PRIMARY KEY,
  batch_id text NOT NULL,
  company_id text NOT NULL,
  row_number integer NOT NULL,
  row_data jsonb NOT NULL,
  errors_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'valid' CHECK(status IN ('valid','invalid','imported','duplicate')),
  imported_record_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch_id,row_number),
  FOREIGN KEY(batch_id,company_id) REFERENCES migration_batches(id,company_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_migration_batch_rows_batch_status ON migration_batch_rows(company_id,batch_id,status,row_number);
