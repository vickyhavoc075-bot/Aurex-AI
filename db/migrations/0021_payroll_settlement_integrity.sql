-- Persist exact payroll remittance splits and net-salary settlements for safe retries.
ALTER TABLE payroll_statutory_payments
  ADD COLUMN IF NOT EXISTS employee_amount_minor bigint NOT NULL DEFAULT 0 CHECK(employee_amount_minor>=0),
  ADD COLUMN IF NOT EXISTS employer_amount_minor bigint NOT NULL DEFAULT 0 CHECK(employer_amount_minor>=0),
  ADD COLUMN IF NOT EXISTS request_hash char(64);
CREATE TABLE IF NOT EXISTS payroll_net_payments (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  payroll_run_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK(amount_minor>0),
  payment_date date NOT NULL,
  payment_reference text NOT NULL,
  journal_entry_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,idempotency_key),
  UNIQUE(company_id,payment_reference)
);
CREATE INDEX IF NOT EXISTS idx_payroll_net_payments_run ON payroll_net_payments(company_id,payroll_run_id);
