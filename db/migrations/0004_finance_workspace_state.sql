CREATE TABLE finance_workspace_state (
  company_id text PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
