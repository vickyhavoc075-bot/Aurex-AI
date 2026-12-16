CREATE TABLE IF NOT EXISTS sales_opportunities (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  customer_name text NOT NULL,
  stage text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead','qualified','proposal','negotiation','won','lost')),
  amount_minor bigint NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  probability smallint NOT NULL DEFAULT 10 CHECK (probability BETWEEN 0 AND 100),
  expected_close_date date,
  owner_email text,
  next_action text,
  notes text,
  created_by text REFERENCES app_users(id),
  updated_by text REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sales_opportunities_company_stage ON sales_opportunities(company_id, stage, updated_at DESC);
CREATE TABLE IF NOT EXISTS hr_employees (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  work_email text NOT NULL,
  job_title text NOT NULL,
  department text NOT NULL,
  manager_email text,
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time','part_time','contract')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','on_leave','inactive')),
  start_date date,
  created_by text REFERENCES app_users(id),
  updated_by text REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_company_email ON hr_employees(company_id, lower(work_email));
CREATE INDEX IF NOT EXISTS idx_hr_employees_company_status ON hr_employees(company_id, status);
CREATE TABLE IF NOT EXISTS hr_leave_requests (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id text NOT NULL REFERENCES hr_employees(id) ON DELETE RESTRICT,
  leave_type text NOT NULL CHECK (leave_type IN ('annual','sick','personal','unpaid','other')),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by text REFERENCES app_users(id),
  reviewed_at timestamptz,
  created_by text REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hr_leave_requests_company_status ON hr_leave_requests(company_id, status, start_date);
