-- Payroll preparation, delivery commitments and durable workflow retry history.

CREATE TABLE IF NOT EXISTS hr_payroll_runs (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  currency char(3) NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','prepared','reviewed','approved','posting','posted','reconciled','cancelled')),
  gross_minor bigint NOT NULL DEFAULT 0 CHECK(gross_minor>=0),
  employee_deductions_minor bigint NOT NULL DEFAULT 0 CHECK(employee_deductions_minor>=0),
  employer_contributions_minor bigint NOT NULL DEFAULT 0 CHECK(employer_contributions_minor>=0),
  net_payable_minor bigint NOT NULL DEFAULT 0 CHECK(net_payable_minor>=0),
  finance_journal_entry_id text,
  prepared_by text NOT NULL,
  reviewed_by text,
  approved_by text,
  posted_by text,
  reconciled_by text,
  prepared_at timestamptz,
  reviewed_at timestamptz,
  approved_at timestamptz,
  posted_at timestamptz,
  reconciled_at timestamptz,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(evidence_json)='array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(prepared_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(reviewed_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(posted_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(reconciled_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(finance_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
  CHECK(period_end>=period_start),
  CHECK(status NOT IN ('approved','posted','reconciled') OR approved_by IS NOT NULL),
  CHECK(status NOT IN ('posted','reconciled') OR (posted_by IS NOT NULL AND finance_journal_entry_id IS NOT NULL)),
  CHECK(status <> 'reconciled' OR reconciled_by IS NOT NULL),
  UNIQUE(id,company_id),
  UNIQUE(company_id,period_start,period_end,currency)
);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_runs_company_period ON hr_payroll_runs(company_id,period_start DESC,status);

CREATE TABLE IF NOT EXISTS hr_payroll_items (
  id text PRIMARY KEY,
  company_id text NOT NULL,
  payroll_run_id text NOT NULL,
  employee_id text NOT NULL,
  gross_minor bigint NOT NULL CHECK(gross_minor>=0),
  employee_deductions_minor bigint NOT NULL DEFAULT 0 CHECK(employee_deductions_minor>=0),
  employer_contributions_minor bigint NOT NULL DEFAULT 0 CHECK(employer_contributions_minor>=0),
  net_payable_minor bigint NOT NULL CHECK(net_payable_minor>=0),
  components_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(components_json)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(payroll_run_id,company_id) REFERENCES hr_payroll_runs(id,company_id) ON DELETE CASCADE,
  FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
  CHECK(net_payable_minor=gross_minor-employee_deductions_minor),
  UNIQUE(payroll_run_id,employee_id)
);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_items_company_run ON hr_payroll_items(company_id,payroll_run_id);

CREATE TABLE IF NOT EXISTS sales_delivery_commitments (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  opportunity_id text NOT NULL,
  commitment_title text NOT NULL CHECK(length(commitment_title) BETWEEN 1 AND 180),
  delivery_start timestamptz NOT NULL,
  delivery_end timestamptz NOT NULL,
  required_headcount integer NOT NULL CHECK(required_headcount BETWEEN 1 AND 10000),
  required_skills_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(required_skills_json)='array'),
  capacity_snapshot_json jsonb NOT NULL CHECK(jsonb_typeof(capacity_snapshot_json)='object'),
  status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','capacity_checked','approval_required','approved','rejected','at_risk','fulfilled','cancelled')),
  capacity_checked_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(opportunity_id,company_id) REFERENCES sales_opportunities(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  CHECK(delivery_end>delivery_start),
  CHECK(status NOT IN ('approved','fulfilled') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_sales_delivery_commitments_company_time ON sales_delivery_commitments(company_id,delivery_start,delivery_end,status);

CREATE TABLE IF NOT EXISTS business_workflow_step_attempts (
  id text PRIMARY KEY,
  company_id text NOT NULL,
  workflow_id text NOT NULL,
  step_id text NOT NULL,
  attempt_no integer NOT NULL CHECK(attempt_no>0),
  status text NOT NULL CHECK(status IN ('started','succeeded','retryable_failure','permanent_failure','verified')),
  input_evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(input_evidence_json)='array'),
  output_evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(output_evidence_json)='array'),
  error_code text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  FOREIGN KEY(workflow_id,company_id) REFERENCES business_workflows(id,company_id) ON DELETE CASCADE,
  FOREIGN KEY(step_id,company_id) REFERENCES business_workflow_steps(id,company_id) ON DELETE CASCADE,
  UNIQUE(step_id,attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_workflow_attempts_company_step ON business_workflow_step_attempts(company_id,step_id,attempt_no DESC);

ALTER TABLE business_workflow_steps
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error_code text,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD CONSTRAINT business_workflow_step_attempt_bounds_ck CHECK(attempt_count>=0 AND max_attempts BETWEEN 1 AND 10);
