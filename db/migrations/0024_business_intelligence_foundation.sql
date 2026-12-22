-- Shared intelligence foundations for Finance, Sales and Workforce.
-- Store references and structured evidence; never duplicate accounting or HR source-of-truth records.

CREATE TABLE IF NOT EXISTS business_memory_entries (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  department text NOT NULL CHECK (department IN ('finance','sales','workforce')),
  memory_type text NOT NULL CHECK (memory_type IN ('decision','outcome','risk','commitment','preference','lesson','milestone')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 4000),
  source_type text NOT NULL,
  source_id text NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence_json)='array'),
  visibility_departments text[] NOT NULL DEFAULT ARRAY[]::text[],
  sensitivity text NOT NULL DEFAULT 'internal' CHECK (sensitivity IN ('internal','confidential','restricted')),
  confidence numeric(5,4) NOT NULL DEFAULT 1 CHECK (confidence BETWEEN 0 AND 1),
  occurred_at timestamptz,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  CHECK (cardinality(visibility_departments) <= 3),
  CHECK (visibility_departments <@ ARRAY['finance','sales','workforce']::text[])
);
CREATE INDEX IF NOT EXISTS idx_business_memory_company_department_time
  ON business_memory_entries(company_id,department,occurred_at DESC,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_memory_company_source
  ON business_memory_entries(company_id,source_type,source_id);

CREATE TABLE IF NOT EXISTS company_operating_policies (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  policy_key text NOT NULL CHECK (length(policy_key) BETWEEN 1 AND 120),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  description text NOT NULL DEFAULT '',
  scope_departments text[] NOT NULL DEFAULT ARRAY[]::text[],
  enforcement text NOT NULL CHECK (enforcement IN ('hard_block','approval_required','warning')),
  rule_json jsonb NOT NULL CHECK (jsonb_typeof(rule_json)='object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,policy_key,version),
  CHECK (cardinality(scope_departments) <= 3),
  CHECK (scope_departments <@ ARRAY['finance','sales','workforce']::text[]),
  CHECK (status <> 'active' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_company_policies_active
  ON company_operating_policies(company_id,status,policy_key);

CREATE TABLE IF NOT EXISTS business_decision_simulations (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  decision_type text NOT NULL,
  affected_departments text[] NOT NULL CHECK (cardinality(affected_departments) BETWEEN 1 AND 3),
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 2000),
  input_evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(input_evidence_json)='array'),
  assumptions_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(assumptions_json)='array'),
  scenarios_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(scenarios_json)='array'),
  limitations_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(limitations_json)='array'),
  model_version text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','approved','rejected','stale')),
  created_by text NOT NULL,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(reviewed_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  CHECK (affected_departments <@ ARRAY['finance','sales','workforce']::text[])
);
CREATE INDEX IF NOT EXISTS idx_decision_simulations_company_status
  ON business_decision_simulations(company_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS department_agent_runs (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  department text NOT NULL CHECK (department IN ('finance','sales','workforce')),
  agent_key text NOT NULL,
  purpose text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
  input_evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(input_evidence_json)='array'),
  output_json jsonb CHECK (output_json IS NULL OR jsonb_typeof(output_json)='object'),
  policy_evaluation_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(policy_evaluation_json)='object'),
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_department_agent_runs_company_department
  ON department_agent_runs(company_id,department,created_at DESC);

CREATE TABLE IF NOT EXISTS hr_employee_documents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id text NOT NULL,
  document_type text NOT NULL CHECK (document_type IN ('identity','address','contract','offer','qualification','policy_acknowledgement','performance','other')),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 240),
  storage_key text NOT NULL,
  content_type text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 26214400),
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  access_class text NOT NULL DEFAULT 'restricted' CHECK (access_class IN ('confidential','restricted')),
  uploaded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(uploaded_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  UNIQUE(company_id,storage_key)
);
CREATE INDEX IF NOT EXISTS idx_hr_employee_documents_employee
  ON hr_employee_documents(company_id,employee_id,document_type);

CREATE TABLE IF NOT EXISTS hr_shift_assignments (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id text NOT NULL,
  shift_start timestamptz NOT NULL,
  shift_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','confirmed','completed','cancelled')),
  role_label text,
  location text,
  notes text,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  CHECK (shift_end > shift_start),
  UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_hr_shift_assignments_company_time
  ON hr_shift_assignments(company_id,shift_start,shift_end,status);

CREATE TABLE IF NOT EXISTS hr_capacity_forecasts (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  forecast_period_start date NOT NULL,
  forecast_period_end date NOT NULL,
  department_label text NOT NULL,
  required_headcount numeric(10,2) NOT NULL CHECK (required_headcount >= 0),
  available_headcount numeric(10,2) NOT NULL CHECK (available_headcount >= 0),
  demand_evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(demand_evidence_json)='array'),
  assumptions_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(assumptions_json)='array'),
  confidence numeric(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  CHECK (forecast_period_end >= forecast_period_start)
);
CREATE INDEX IF NOT EXISTS idx_hr_capacity_forecasts_company_period
  ON hr_capacity_forecasts(company_id,forecast_period_start,forecast_period_end);
