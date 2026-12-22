-- Multi-department, approval-gated workflows with durable task links and verifiable completion.
CREATE TABLE IF NOT EXISTS business_workflows (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  workflow_type text NOT NULL CHECK(workflow_type IN ('sales_workforce_delivery_alignment','quote_to_cash_readiness','hiring_budget_readiness')),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
  rationale text NOT NULL CHECK(length(rationale) BETWEEN 1 AND 2000),
  source_signal text NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(evidence_json)='array'),
  status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','approved','in_progress','completed','rejected','failed')),
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  completed_at timestamptz,
  verification_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,company_id),
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_business_workflows_company_status ON business_workflows(company_id,status,created_at DESC);

ALTER TABLE department_work_items
  ADD CONSTRAINT department_work_items_id_company_uq UNIQUE(id,company_id);

CREATE TABLE IF NOT EXISTS business_workflow_steps (
  id text PRIMARY KEY,
  company_id text NOT NULL,
  workflow_id text NOT NULL,
  sequence_no integer NOT NULL CHECK(sequence_no BETWEEN 1 AND 20),
  department text NOT NULL CHECK(department IN ('finance','sales','workforce')),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
  instructions text NOT NULL DEFAULT '',
  status_note text,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(evidence_json)='array'),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','open','in_progress','blocked','completed','verified','cancelled')),
  work_item_id text,
  completed_by text,
  completed_at timestamptz,
  verification_json jsonb,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workflow_id,sequence_no),
  UNIQUE(work_item_id,company_id),
  UNIQUE(id,company_id),
  FOREIGN KEY(workflow_id,company_id) REFERENCES business_workflows(id,company_id) ON DELETE CASCADE,
  FOREIGN KEY(work_item_id,company_id) REFERENCES department_work_items(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(completed_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_business_workflow_steps_company_workflow ON business_workflow_steps(company_id,workflow_id,sequence_no);

ALTER TABLE department_work_items
  ADD COLUMN IF NOT EXISTS workflow_id text,
  ADD CONSTRAINT department_work_items_workflow_company_fk FOREIGN KEY(workflow_id,company_id) REFERENCES business_workflows(id,company_id) ON DELETE RESTRICT;

