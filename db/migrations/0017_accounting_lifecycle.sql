-- Accounting lifecycle foundations: payroll, assets, debt, FX, notes,
-- recurring source documents, fiscal periods, idempotency and recovery evidence.
-- All money is stored in integer minor units. All operational records are tenant-scoped.
CREATE TABLE IF NOT EXISTS payroll_runs (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  period_start date NOT NULL,
  period_end date NOT NULL,
  payment_date date,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','posted','paid','cancelled')),
  gross_pay_minor bigint NOT NULL DEFAULT 0 CHECK(gross_pay_minor>=0),
  employee_deductions_minor bigint NOT NULL DEFAULT 0 CHECK(employee_deductions_minor>=0),
  employer_contributions_minor bigint NOT NULL DEFAULT 0 CHECK(employer_contributions_minor>=0),
  net_pay_minor bigint NOT NULL DEFAULT 0 CHECK(net_pay_minor>=0),
  journal_entry_id text,
  created_by text,
  approved_by text,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(period_end>=period_start),
  CHECK(net_pay_minor=gross_pay_minor-employee_deductions_minor),
  UNIQUE(company_id,period_start,period_end),
  UNIQUE(id,company_id),
  FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_payroll_runs_company_period ON payroll_runs(company_id,period_start,period_end,status);

CREATE TABLE IF NOT EXISTS payroll_run_lines (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  payroll_run_id text NOT NULL,
  employee_reference text NOT NULL,
  component_code text NOT NULL,
  component_type text NOT NULL CHECK(component_type IN ('earning','employee_deduction','employer_contribution')),
  amount_minor bigint NOT NULL CHECK(amount_minor>=0),
  tax_code text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,payroll_run_id,employee_reference,component_code)
);
CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON payroll_run_lines(company_id,payroll_run_id);

CREATE TABLE IF NOT EXISTS payroll_statutory_liabilities (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  payroll_run_id text NOT NULL,
  authority_code text NOT NULL,
  liability_type text NOT NULL CHECK(liability_type IN ('income_tax','provident_fund','esi','professional_tax','other')),
  due_date date NOT NULL,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  assessed_minor bigint NOT NULL CHECK(assessed_minor>=0),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK(paid_minor>=0 AND paid_minor<=assessed_minor),
  liability_journal_id text,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','part_paid','paid','disputed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(liability_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,payroll_run_id,authority_code,liability_type),
  UNIQUE(id,company_id),
  FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_payroll_statutory_due ON payroll_statutory_liabilities(company_id,status,due_date);

CREATE TABLE IF NOT EXISTS payroll_statutory_payments (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  liability_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK(amount_minor>0),
  payment_date date NOT NULL,
  payment_reference text NOT NULL,
  journal_entry_id text NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(liability_id,company_id) REFERENCES payroll_statutory_liabilities(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,idempotency_key),
  UNIQUE(company_id,payment_reference)
);

ALTER TABLE fixed_assets ADD CONSTRAINT fixed_assets_id_company_uq UNIQUE(id,company_id);

CREATE TABLE IF NOT EXISTS fixed_asset_depreciation_runs (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  asset_id text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  depreciation_minor bigint NOT NULL CHECK(depreciation_minor>0),
  opening_accumulated_minor bigint NOT NULL CHECK(opening_accumulated_minor>=0),
  closing_accumulated_minor bigint NOT NULL CHECK(closing_accumulated_minor>=opening_accumulated_minor),
  journal_entry_id text NOT NULL,
  status text NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(period_end>=period_start),
  CHECK(closing_accumulated_minor=opening_accumulated_minor+depreciation_minor),
  FOREIGN KEY(asset_id,company_id) REFERENCES fixed_assets(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,asset_id,period_start,period_end)
);
CREATE INDEX IF NOT EXISTS idx_asset_depreciation_period ON fixed_asset_depreciation_runs(company_id,period_end);

CREATE TABLE IF NOT EXISTS finance_loans (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  lender_name text NOT NULL,
  reference text NOT NULL,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  principal_minor bigint NOT NULL CHECK(principal_minor>0),
  outstanding_principal_minor bigint NOT NULL CHECK(outstanding_principal_minor>=0 AND outstanding_principal_minor<=principal_minor),
  annual_interest_bps integer NOT NULL CHECK(annual_interest_bps BETWEEN 0 AND 100000),
  compounding text NOT NULL DEFAULT 'monthly' CHECK(compounding IN ('simple','monthly')),
  start_date date NOT NULL,
  maturity_date date NOT NULL,
  disbursement_journal_id text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','repaid','defaulted','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(maturity_date>=start_date),
  FOREIGN KEY(disbursement_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,reference),
  UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_finance_loans_status ON finance_loans(company_id,status,maturity_date);

CREATE TABLE IF NOT EXISTS finance_loan_installments (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  loan_id text NOT NULL,
  installment_number integer NOT NULL CHECK(installment_number>0),
  due_date date NOT NULL,
  opening_principal_minor bigint NOT NULL CHECK(opening_principal_minor>=0),
  principal_due_minor bigint NOT NULL CHECK(principal_due_minor>=0),
  interest_due_minor bigint NOT NULL CHECK(interest_due_minor>=0),
  principal_paid_minor bigint NOT NULL DEFAULT 0 CHECK(principal_paid_minor>=0 AND principal_paid_minor<=principal_due_minor),
  interest_paid_minor bigint NOT NULL DEFAULT 0 CHECK(interest_paid_minor>=0 AND interest_paid_minor<=interest_due_minor),
  payment_journal_id text,
  status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','part_paid','paid','overdue')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(loan_id,company_id) REFERENCES finance_loans(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(payment_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,loan_id,installment_number)
);
CREATE INDEX IF NOT EXISTS idx_loan_installments_due ON finance_loan_installments(company_id,status,due_date);

CREATE TABLE IF NOT EXISTS finance_fx_revaluations (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  account_code text NOT NULL,
  foreign_currency char(3) NOT NULL CHECK(foreign_currency ~ '^[A-Z]{3}$'),
  base_currency char(3) NOT NULL CHECK(base_currency ~ '^[A-Z]{3}$'),
  valuation_date date NOT NULL,
  foreign_balance_minor bigint NOT NULL,
  prior_rate numeric(24,12) NOT NULL CHECK(prior_rate>0),
  closing_rate numeric(24,12) NOT NULL CHECK(closing_rate>0),
  prior_base_minor bigint NOT NULL,
  closing_base_minor bigint NOT NULL,
  difference_base_minor bigint NOT NULL,
  journal_entry_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,account_code) REFERENCES ledger_accounts(company_id,code) ON DELETE RESTRICT,
  FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,account_code,foreign_currency,valuation_date)
);

CREATE TABLE IF NOT EXISTS finance_credit_debit_notes (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  note_type text NOT NULL CHECK(note_type IN ('credit','debit')),
  direction text NOT NULL CHECK(direction IN ('customer','supplier')),
  party_key text NOT NULL,
  note_number text NOT NULL,
  original_journal_id text NOT NULL,
  note_journal_id text NOT NULL,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK(amount_minor>0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK(tax_minor>=0 AND tax_minor<=amount_minor),
  reason text NOT NULL,
  refund_journal_id text,
  status text NOT NULL DEFAULT 'posted' CHECK(status IN ('draft','posted','refunded','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(original_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(note_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(refund_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,note_number)
);

CREATE TABLE IF NOT EXISTS recurring_finance_documents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_type text NOT NULL CHECK(document_type IN ('customer_invoice','supplier_bill')),
  party_key text NOT NULL,
  template_json jsonb NOT NULL,
  currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  frequency text NOT NULL CHECK(frequency IN ('weekly','monthly','quarterly','yearly')),
  interval_count integer NOT NULL DEFAULT 1 CHECK(interval_count BETWEEN 1 AND 120),
  next_run_date date NOT NULL,
  end_date date,
  last_generated_date date,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','completed')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(end_date IS NULL OR end_date>=next_run_date),
  UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_recurring_finance_due ON recurring_finance_documents(company_id,status,next_run_date);

CREATE TABLE IF NOT EXISTS recurring_finance_document_runs (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  schedule_id text NOT NULL,
  scheduled_date date NOT NULL,
  generated_journal_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(schedule_id,company_id) REFERENCES recurring_finance_documents(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(generated_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,schedule_id,scheduled_date)
);

CREATE TABLE IF NOT EXISTS accounting_periods (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  period_name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','closing','closed','reopened')),
  closed_by text,
  closed_at timestamptz,
  reopened_by text,
  reopened_at timestamptz,
  closing_journal_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(end_date>=start_date),
  FOREIGN KEY(closing_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,period_name),
  UNIQUE(company_id,start_date,end_date)
);
CREATE INDEX IF NOT EXISTS idx_accounting_periods_range ON accounting_periods(company_id,start_date,end_date,status);

CREATE TABLE IF NOT EXISTS finance_idempotency_keys (
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  operation text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash char(64) NOT NULL,
  response_json jsonb,
  resource_id text,
  status text NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY(company_id,operation,idempotency_key)
);

CREATE TABLE IF NOT EXISTS finance_recovery_operations (
  id text PRIMARY KEY,
  company_id text REFERENCES companies(id) ON DELETE RESTRICT,
  operation_type text NOT NULL CHECK(operation_type IN ('upload','posting','bank_import','bank_payment','backup','restore')),
  resource_id text,
  idempotency_key text,
  status text NOT NULL CHECK(status IN ('started','succeeded','failed','rolled_back','verified')),
  attempt integer NOT NULL DEFAULT 1 CHECK(attempt>0),
  error_code text,
  error_summary text,
  verification_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_finance_recovery_status ON finance_recovery_operations(status,started_at);

CREATE TABLE IF NOT EXISTS finance_backup_restore_drills (
  id text PRIMARY KEY,
  provider text NOT NULL,
  backup_reference text NOT NULL,
  restore_reference text,
  status text NOT NULL CHECK(status IN ('planned','running','passed','failed')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  verification_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);
