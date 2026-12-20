-- Payroll net-pay clearing account used for accrued salary awaiting payment.
INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance,is_active)
SELECT id,'2180','Net payroll payable','liability','credit',true
FROM companies
ON CONFLICT(company_id,code) DO NOTHING;
