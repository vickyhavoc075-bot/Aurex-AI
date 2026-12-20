-- Finance settings must remain owned by a user in the same company and stay within
-- the same validation limits enforced by the API.
ALTER TABLE company_finance_preferences
  ADD CONSTRAINT finance_preferences_updated_by_company_fk
  FOREIGN KEY (updated_by, company_id)
  REFERENCES app_users (id, company_id)
  ON DELETE RESTRICT NOT VALID;

ALTER TABLE company_finance_preferences
  ADD CONSTRAINT finance_preferences_cash_buffer_nonnegative_ck
  CHECK (cash_buffer_minor >= 0) NOT VALID;

ALTER TABLE company_finance_preferences
  ADD CONSTRAINT finance_preferences_collection_speed_ck
  CHECK (collection_speed_days BETWEEN 0 AND 60) NOT VALID;

ALTER TABLE company_finance_preferences
  ADD CONSTRAINT finance_preferences_recurring_flows_array_ck
  CHECK (jsonb_typeof(recurring_flows_json) = 'array') NOT VALID;
