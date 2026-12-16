INSERT INTO public.ledger_accounts(company_id,code,name,account_type,normal_balance,is_active)
SELECT c.id,v.code,v.name,v.account_type,v.normal_balance,1
FROM public.companies c
CROSS JOIN (VALUES
  ('2160','Employee payroll deductions payable','liability','credit'),
  ('2170','Employer payroll contributions payable','liability','credit'),
  ('5600','Salaries and wages expense','expense','debit'),
  ('5610','Employer payroll contributions expense','expense','debit')
) AS v(code,name,account_type,normal_balance)
ON CONFLICT(company_id,code) DO NOTHING;
