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
