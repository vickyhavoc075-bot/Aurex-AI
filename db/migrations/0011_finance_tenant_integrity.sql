-- Finance tenant-integrity hardening.
-- Keep company ownership consistent across documents, bank imports, statement lines,
-- reconciliation headers/lines and matched journal entries.
ALTER TABLE company_documents
  ADD CONSTRAINT company_documents_id_company_uq UNIQUE (id, company_id);

ALTER TABLE bank_statement_imports
  ADD CONSTRAINT bank_statement_imports_id_company_uq UNIQUE (id, company_id);

ALTER TABLE bank_statement_imports
  ADD CONSTRAINT bank_statement_imports_document_company_fk
  FOREIGN KEY (document_id, company_id)
  REFERENCES company_documents (id, company_id)
  ON DELETE RESTRICT NOT VALID;

ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_import_company_fk
  FOREIGN KEY (import_id, company_id)
  REFERENCES bank_statement_imports (id, company_id)
  ON DELETE RESTRICT NOT VALID;

ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_matched_journal_company_fk
  FOREIGN KEY (matched_journal_id, company_id)
  REFERENCES journal_entries (id, company_id)
  ON DELETE RESTRICT NOT VALID;

ALTER TABLE bank_reconciliations
  ADD CONSTRAINT bank_reconciliations_id_company_uq UNIQUE (id, company_id);

ALTER TABLE bank_reconciliation_lines
  ADD CONSTRAINT bank_reconciliation_lines_header_company_fk
  FOREIGN KEY (reconciliation_id, company_id)
  REFERENCES bank_reconciliations (id, company_id)
  ON DELETE RESTRICT NOT VALID;

-- These checks apply immediately to new/updated statement lines. They are NOT VALID
-- initially so legacy data, if any, is not silently rewritten or blocked at deploy time.
ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_positive_amount_ck
  CHECK (amount_minor > 0) NOT VALID;

ALTER TABLE bank_statement_import_lines
  ADD CONSTRAINT bank_statement_lines_status_ck
  CHECK (status IN ('pending_review', 'matched', 'posted', 'ignored')) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_bank_statement_import_lines_company_import
  ON bank_statement_import_lines (company_id, import_id, line_date);
