-- Add approval-gated coordinated workflow types for the six additional departments.
DO $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT conname FROM pg_constraint
    WHERE conrelid='business_workflows'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) ILIKE '%workflow_type%'
  LOOP
    EXECUTE format('ALTER TABLE business_workflows DROP CONSTRAINT %I',item.conname);
  END LOOP;
END $$;

ALTER TABLE business_workflows
  ADD CONSTRAINT business_workflow_type_all_departments_check
  CHECK (workflow_type IN (
    'sales_workforce_delivery_alignment',
    'quote_to_cash_readiness',
    'hiring_budget_readiness',
    'inventory_procurement_replenishment_review',
    'customer_success_sales_followup_review',
    'operations_workforce_capacity_review',
    'risk_finance_control_review',
    'strategy_execution_alignment_review'
  ));
