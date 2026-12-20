CREATE TABLE IF NOT EXISTS department_operational_records (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  department text NOT NULL CHECK (department IN ('inventory','procurement','customer_success','operations','risk','strategy')),
  record_type text NOT NULL CHECK (record_type IN (
    'stock_item','stock_movement','replenishment',
    'purchase_request','supplier_order','supplier',
    'customer_account','service_case','renewal',
    'process','operational_task','incident',
    'risk_register','control','exception',
    'strategic_goal','initiative','milestone'
  )),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','blocked','completed','cancelled','at_risk')),
  owner_reference text,
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  currency char(3),
  due_date date,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_department_operational_records_company_department_status
  ON department_operational_records(company_id,department,status,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_department_operational_records_due
  ON department_operational_records(company_id,department,due_date) WHERE due_date IS NOT NULL;
