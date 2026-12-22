-- Extend shared business memory, policy scopes and decision simulations
-- from the initial three departments to all supported departments.
DO $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT conname FROM pg_constraint
    WHERE conrelid='business_memory_entries'::regclass AND contype='c'
      AND (pg_get_constraintdef(oid) ILIKE '%department IN%'
        OR pg_get_constraintdef(oid) ILIKE '%visibility_departments%')
  LOOP
    EXECUTE format('ALTER TABLE business_memory_entries DROP CONSTRAINT %I',item.conname);
  END LOOP;

  FOR item IN
    SELECT conname FROM pg_constraint
    WHERE conrelid='company_operating_policies'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) ILIKE '%scope_departments%'
  LOOP
    EXECUTE format('ALTER TABLE company_operating_policies DROP CONSTRAINT %I',item.conname);
  END LOOP;

  FOR item IN
    SELECT conname FROM pg_constraint
    WHERE conrelid='business_decision_simulations'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) ILIKE '%affected_departments%'
  LOOP
    EXECUTE format('ALTER TABLE business_decision_simulations DROP CONSTRAINT %I',item.conname);
  END LOOP;
END $$;

ALTER TABLE business_memory_entries
  ADD CONSTRAINT business_memory_department_all_check
    CHECK (department IN ('finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy')),
  ADD CONSTRAINT business_memory_visibility_count_check
    CHECK (cardinality(visibility_departments) <= 9),
  ADD CONSTRAINT business_memory_visibility_all_check
    CHECK (visibility_departments <@ ARRAY['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']::text[]);

ALTER TABLE company_operating_policies
  ADD CONSTRAINT company_policy_scope_count_check
    CHECK (cardinality(scope_departments) <= 9),
  ADD CONSTRAINT company_policy_scope_all_check
    CHECK (scope_departments <@ ARRAY['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']::text[]);

ALTER TABLE business_decision_simulations
  ADD CONSTRAINT decision_simulation_department_count_check
    CHECK (cardinality(affected_departments) BETWEEN 1 AND 9),
  ADD CONSTRAINT decision_simulation_department_all_check
    CHECK (affected_departments <@ ARRAY['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']::text[]);
