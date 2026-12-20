ALTER TABLE app_user_feature_permissions
  DROP CONSTRAINT IF EXISTS app_user_feature_permissions_feature_key_check;

ALTER TABLE app_user_feature_permissions
  ADD CONSTRAINT app_user_feature_permissions_feature_key_check
  CHECK (feature_key IN (
    'finance.overview','finance.invoices','finance.documents','finance.banking',
    'finance.working_capital','finance.intelligence','finance.charts','finance.activity',
    'finance.reports','finance.clients','finance.settings','hr.personnel_records'
  ));
