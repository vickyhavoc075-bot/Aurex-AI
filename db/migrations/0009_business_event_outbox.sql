-- Strengthen tenant boundaries on records that reference other company-owned rows.
ALTER TABLE bank_statement_imports
  ADD CONSTRAINT bank_statement_imports_id_company_uq UNIQUE(id,company_id),
  ADD CONSTRAINT bank_statement_import_document_company_fk FOREIGN KEY(document_id,company_id) REFERENCES company_documents(id,company_id) ON DELETE RESTRICT;
ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_import_company_fk FOREIGN KEY(import_id,company_id) REFERENCES bank_statement_imports(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT bank_statement_lines_matched_journal_company_fk FOREIGN KEY(matched_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT;
ALTER TABLE hr_employees
  ADD CONSTRAINT hr_employees_id_company_uq UNIQUE(id,company_id),
  ADD CONSTRAINT hr_employees_created_by_company_fk FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT hr_employees_updated_by_company_fk FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;
ALTER TABLE hr_leave_requests
  ADD CONSTRAINT hr_leave_employee_company_fk FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT hr_leave_created_by_company_fk FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT hr_leave_reviewed_by_company_fk FOREIGN KEY(reviewed_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;
ALTER TABLE sales_opportunities
  ADD CONSTRAINT sales_opportunity_created_by_company_fk FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT sales_opportunity_updated_by_company_fk FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;
ALTER TABLE ledger_audit_events
  ADD CONSTRAINT ledger_audit_actor_company_fk FOREIGN KEY(actor_user_id,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;
ALTER TABLE app_user_feature_permissions
  ADD CONSTRAINT app_user_feature_user_company_fk FOREIGN KEY(user_id,company_id) REFERENCES app_users(id,company_id) ON DELETE CASCADE,
  ADD CONSTRAINT app_user_feature_updater_company_fk FOREIGN KEY(updated_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;

CREATE TABLE business_event_outbox (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source_department text NOT NULL CHECK (source_department IN ('finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy')),
  event_type text NOT NULL,
  source_id text NOT NULL,
  journal_id text,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(payload_json)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,source_department,event_type,source_id),
  UNIQUE(id,company_id),
  FOREIGN KEY(journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX business_event_outbox_company_created ON business_event_outbox(company_id,created_at DESC);

CREATE TABLE business_event_deliveries (
  id text PRIMARY KEY,
  company_id text NOT NULL,
  event_id text NOT NULL,
  target_department text NOT NULL CHECK (target_department IN ('finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','acknowledged')),
  acknowledged_by text,
  acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(event_id,target_department),
  FOREIGN KEY(event_id,company_id) REFERENCES business_event_outbox(id,company_id) ON DELETE CASCADE,
  FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY(acknowledged_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX business_event_delivery_queue ON business_event_deliveries(company_id,target_department,status,created_at);
