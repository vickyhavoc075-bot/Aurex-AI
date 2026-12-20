-- Strengthen tenant ownership on reconciliation headers and their line items.
-- Existing document/import/journal composite tenant keys are already enforced by migration 0009.
ALTER TABLE bank_reconciliations
  ADD CONSTRAINT bank_reconciliations_id_company_uq UNIQUE (id, company_id);

ALTER TABLE bank_reconciliation_lines
  ADD CONSTRAINT bank_reconciliation_lines_header_company_fk
  FOREIGN KEY (reconciliation_id, company_id)
  REFERENCES bank_reconciliations (id, company_id)
  ON DELETE RESTRICT NOT VALID;

-- A statement line stores magnitude separately from direction; zero/negative magnitudes
-- are invalid for new or updated records. NOT VALID avoids rewriting legacy records.
ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_positive_amount_ck
  CHECK (amount_minor > 0) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_bank_reconciliation_lines_company_header
  ON bank_reconciliation_lines (company_id, reconciliation_id);
