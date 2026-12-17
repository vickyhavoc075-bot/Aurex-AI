-- Durable document decisions and one-to-one journal linkage.
ALTER TABLE app_users ADD CONSTRAINT app_users_id_company_uq UNIQUE(id,company_id);

ALTER TABLE company_documents
  ADD COLUMN review_status text NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending','approved','rejected')),
  ADD COLUMN reviewed_by text,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN review_note text,
  ADD COLUMN posted_journal_id text,
  ADD CONSTRAINT company_documents_id_company_unique UNIQUE (id,company_id),
  ADD CONSTRAINT company_documents_reviewer_company_fk FOREIGN KEY(reviewed_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_documents_posted_journal_fk
    FOREIGN KEY (posted_journal_id,company_id)
    REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX company_documents_posted_journal_once
  ON company_documents(company_id,posted_journal_id)
  WHERE posted_journal_id IS NOT NULL;
CREATE INDEX company_documents_review_queue
  ON company_documents(company_id,review_status,created_at DESC);
