CREATE TABLE IF NOT EXISTS department_work_items (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  department text NOT NULL CHECK (department IN ('finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','blocked','completed','cancelled')),
  due_date date,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_department_work_items_company_department_status
  ON department_work_items(company_id,department,status,updated_at DESC);
