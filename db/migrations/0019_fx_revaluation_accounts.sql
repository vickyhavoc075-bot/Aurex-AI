-- Verified-rate foreign-currency revaluation audit and dedicated FX accounts.
ALTER TABLE finance_fx_revaluations
  ADD COLUMN balance_source text NOT NULL DEFAULT 'user_attested'
  CHECK(balance_source IN ('bank_statement','customer_subledger','supplier_subledger','loan_register','manual_reconciled','user_attested'));
INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance,is_active)
SELECT id,v.code,v.name,v.account_type,v.normal_balance,true
FROM companies
CROSS JOIN (VALUES
  ('4300','Foreign exchange gain','income','credit'),
  ('5450','Foreign exchange loss','expense','debit')
) AS v(code,name,account_type,normal_balance)
ON CONFLICT(company_id,code) DO NOTHING;
