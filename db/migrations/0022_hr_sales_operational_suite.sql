-- HR and Sales operational suite. Tenant-scoped records, audit-ready and approval-led.
CREATE UNIQUE INDEX IF NOT EXISTS sales_opportunities_id_company_uq ON sales_opportunities(id,company_id);

CREATE TABLE IF NOT EXISTS sales_leads (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 full_name text NOT NULL CHECK(length(full_name) BETWEEN 1 AND 160),
 company_name text NOT NULL CHECK(length(company_name) BETWEEN 1 AND 180),
 email text, phone text, source text NOT NULL DEFAULT 'other',
 status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','contacted','qualified','disqualified','converted')),
 owner_email text, notes text, converted_opportunity_id text,
 created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(converted_opportunity_id,company_id) REFERENCES sales_opportunities(id,company_id) ON DELETE RESTRICT,
 UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_sales_leads_company_status ON sales_leads(company_id,status,updated_at DESC);

CREATE TABLE IF NOT EXISTS sales_accounts (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 180), industry text, website text,
 billing_email text, phone text, owner_email text,
 status text NOT NULL DEFAULT 'prospect' CHECK(status IN ('prospect','customer','inactive')),
 notes text, created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,name), UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_sales_accounts_company_status ON sales_accounts(company_id,status,name);

CREATE TABLE IF NOT EXISTS sales_contacts (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 account_id text NOT NULL, full_name text NOT NULL CHECK(length(full_name) BETWEEN 1 AND 160),
 email text, phone text, job_title text, is_primary boolean NOT NULL DEFAULT false,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(account_id,company_id) REFERENCES sales_accounts(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_sales_contacts_company_account ON sales_contacts(company_id,account_id);

CREATE TABLE IF NOT EXISTS sales_activities (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 activity_type text NOT NULL CHECK(activity_type IN ('call','email','meeting','task','note','demo')),
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 180), details text,
 account_id text, opportunity_id text, lead_id text, owner_email text,
 due_at timestamptz, completed_at timestamptz,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','completed','cancelled')),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(account_id,company_id) REFERENCES sales_accounts(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(opportunity_id,company_id) REFERENCES sales_opportunities(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(lead_id,company_id) REFERENCES sales_leads(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 CHECK(num_nonnulls(account_id,opportunity_id,lead_id)<=1)
);
CREATE INDEX IF NOT EXISTS idx_sales_activities_company_due ON sales_activities(company_id,status,due_at);

CREATE TABLE IF NOT EXISTS sales_quotes (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 opportunity_id text NOT NULL, quote_number text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_approval','approved','sent','accepted','rejected','expired','cancelled')),
 currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 subtotal_minor bigint NOT NULL CHECK(subtotal_minor>=0),
 tax_minor bigint NOT NULL DEFAULT 0 CHECK(tax_minor>=0),
 total_minor bigint NOT NULL CHECK(total_minor=subtotal_minor+tax_minor),
 valid_until date, line_items jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(line_items)='array'),
 approved_by text, approved_at timestamptz, created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(opportunity_id,company_id) REFERENCES sales_opportunities(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,quote_number)
);
CREATE INDEX IF NOT EXISTS idx_sales_quotes_company_status ON sales_quotes(company_id,status,updated_at DESC);

CREATE TABLE IF NOT EXISTS sales_targets (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 owner_email text, period_start date NOT NULL, period_end date NOT NULL,
 target_minor bigint NOT NULL CHECK(target_minor>=0), currency char(3) NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 CHECK(period_end>=period_start), UNIQUE(company_id,owner_email,period_start,period_end)
);
CREATE INDEX IF NOT EXISTS idx_sales_targets_company_period ON sales_targets(company_id,period_start,period_end);

CREATE TABLE IF NOT EXISTS hr_attendance (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 employee_id text NOT NULL, attendance_date date NOT NULL,
 status text NOT NULL CHECK(status IN ('present','absent','remote','half_day','holiday','leave')),
 check_in timestamptz, check_out timestamptz, hours numeric(5,2),
 notes text, created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 CHECK(check_out IS NULL OR check_in IS NOT NULL AND check_out>check_in),
 CHECK(hours IS NULL OR hours BETWEEN 0 AND 24),
 UNIQUE(company_id,employee_id,attendance_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_attendance_company_date ON hr_attendance(company_id,attendance_date,status);

CREATE TABLE IF NOT EXISTS hr_leave_balances (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 employee_id text NOT NULL, leave_year integer NOT NULL CHECK(leave_year BETWEEN 2000 AND 2200),
 leave_type text NOT NULL CHECK(leave_type IN ('annual','sick','personal','unpaid','other')),
 entitled_days numeric(6,2) NOT NULL DEFAULT 0 CHECK(entitled_days>=0),
 carried_days numeric(6,2) NOT NULL DEFAULT 0 CHECK(carried_days>=0),
 adjustment_days numeric(6,2) NOT NULL DEFAULT 0,
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,employee_id,leave_year,leave_type)
);
CREATE TABLE IF NOT EXISTS hr_requisitions (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160), department text NOT NULL,
 employment_type text NOT NULL CHECK(employment_type IN ('full_time','part_time','contract')),
 headcount integer NOT NULL DEFAULT 1 CHECK(headcount BETWEEN 1 AND 100),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','open','on_hold','filled','cancelled')),
 location text, salary_min_minor bigint CHECK(salary_min_minor IS NULL OR salary_min_minor>=0),
 salary_max_minor bigint CHECK(salary_max_minor IS NULL OR salary_max_minor>=0),
 description text, hiring_manager_email text, target_start_date date,
 created_by text NOT NULL, updated_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 CHECK(salary_max_minor IS NULL OR salary_min_minor IS NULL OR salary_max_minor>=salary_min_minor),
 UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_hr_requisitions_company_status ON hr_requisitions(company_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS hr_candidates (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 requisition_id text NOT NULL, full_name text NOT NULL CHECK(length(full_name) BETWEEN 1 AND 160),
 email text, phone text, source text, stage text NOT NULL DEFAULT 'applied'
 CHECK(stage IN ('applied','screening','interview','offer','hired','rejected','withdrawn')),
 rating smallint CHECK(rating IS NULL OR rating BETWEEN 1 AND 5),
 notes text, created_by text NOT NULL, updated_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(requisition_id,company_id) REFERENCES hr_requisitions(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_hr_candidates_company_stage ON hr_candidates(company_id,stage,updated_at DESC);

CREATE TABLE IF NOT EXISTS hr_onboarding_tasks (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 employee_id text NOT NULL, title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
 owner_email text, due_date date, status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','completed','blocked')),
 completed_at timestamptz, created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_hr_onboarding_company_employee ON hr_onboarding_tasks(company_id,employee_id,status);

CREATE TABLE IF NOT EXISTS hr_performance_reviews (
 id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 employee_id text NOT NULL, review_period_start date NOT NULL, review_period_end date NOT NULL,
 rating smallint NOT NULL CHECK(rating BETWEEN 1 AND 5),
 goals jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(goals)='array'),
 strengths text, development_areas text, manager_comments text,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','acknowledged','closed')),
 reviewer_email text, created_by text NOT NULL, updated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
 CHECK(review_period_end>=review_period_start)
);
CREATE INDEX IF NOT EXISTS idx_hr_reviews_company_period ON hr_performance_reviews(company_id,review_period_end DESC);
