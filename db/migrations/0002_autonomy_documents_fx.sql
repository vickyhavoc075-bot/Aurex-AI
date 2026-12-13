-- AUREX Finance autonomy, documents, bank statement review and FX schema.
-- Binary document payloads are stored in durable object storage, never on the app filesystem.

CREATE TABLE company_budgets (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  metric text NOT NULL CHECK(metric IN ('revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit','gross_profit_target','inventory_limit','debt_limit','tax_liability_limit')),
  label text NOT NULL,
  target_minor bigint NOT NULL CHECK(target_minor>0),
  period_start date NOT NULL,
  period_end date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(period_end>=period_start),
  UNIQUE(company_id,metric,period_start,period_end)
);

CREATE TABLE autonomy_insights (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  dedupe_key text NOT NULL UNIQUE,
  severity text NOT NULL CHECK(severity IN ('critical','warning','info')),
  category text NOT NULL,
  title text NOT NULL,
  detail text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  resolved_at timestamptz
);
CREATE INDEX idx_autonomy_insights_company_status ON autonomy_insights(company_id,status,last_seen);

CREATE TABLE autonomy_runtime (
  company_id text PRIMARY KEY REFERENCES companies(id),
  status text NOT NULL DEFAULT 'starting',
  last_check_at timestamptz,
  last_error text,
  checks_completed bigint NOT NULL DEFAULT 0
);

CREATE TABLE company_documents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  client_name text NOT NULL,
  category text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK(size_bytes>=0),
  sha256 char(64) NOT NULL,
  storage_provider text NOT NULL,
  storage_bucket text,
  storage_key text NOT NULL,
  extraction_status text NOT NULL DEFAULT 'queued',
  extraction_json jsonb,
  extraction_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,client_name,sha256)
);
CREATE INDEX idx_company_documents_queue ON company_documents(extraction_status,created_at);
CREATE INDEX idx_company_documents_client ON company_documents(company_id,client_name,created_at);

CREATE TABLE bank_statement_imports (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id),
  document_id text NOT NULL UNIQUE REFERENCES company_documents(id),
  statement_start date,
  statement_end date,
  opening_balance numeric(20,4),
  closing_balance numeric(20,4),
  currency char(3),
  bank_name text,
  account_last4 text,
  status text NOT NULL DEFAULT 'needs_review',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bank_statement_import_lines (
  id text PRIMARY KEY,
  import_id text NOT NULL REFERENCES bank_statement_imports(id) ON DELETE RESTRICT,
  company_id text NOT NULL REFERENCES companies(id),
  line_date date,
  description text NOT NULL,
  amount_minor bigint NOT NULL,
  direction text NOT NULL CHECK(direction IN ('credit','debit')),
  balance_minor bigint,
  reference text,
  status text NOT NULL DEFAULT 'pending_review',
  matched_journal_id text,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_bank_statement_lines_review ON bank_statement_import_lines(company_id,status,line_date);

CREATE TABLE exchange_rates (
  base_currency char(3) NOT NULL,
  quote_currency char(3) NOT NULL,
  rate_date date NOT NULL,
  rate numeric(24,12) NOT NULL CHECK(rate>0),
  source text NOT NULL,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY(base_currency,quote_currency,rate_date)
);
CREATE INDEX idx_exchange_rates_pair_date ON exchange_rates(base_currency,quote_currency,rate_date DESC);
