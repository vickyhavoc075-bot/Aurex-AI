CREATE TABLE IF NOT EXISTS app_user_feature_permissions (
  user_id text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  feature_key text NOT NULL CHECK (feature_key IN (
    'finance.overview','finance.invoices','finance.documents','finance.banking',
    'finance.working_capital','finance.intelligence','finance.activity',
    'finance.reports','finance.clients','finance.settings'
  )),
  allowed smallint NOT NULL CHECK (allowed IN (0,1)),
  updated_by text REFERENCES app_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, feature_key)
);
CREATE INDEX IF NOT EXISTS idx_app_user_feature_permissions_company
  ON app_user_feature_permissions(company_id, user_id);
