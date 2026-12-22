-- Require traceable source evidence for foreign-currency balance revaluation.
ALTER TABLE finance_fx_revaluations
  ADD COLUMN IF NOT EXISTS evidence_reference text;
