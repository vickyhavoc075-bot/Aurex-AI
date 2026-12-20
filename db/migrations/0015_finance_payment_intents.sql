CREATE TABLE IF NOT EXISTS finance_payment_intents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  bill_journal_entry_id text NOT NULL,
  supplier_party_key text NOT NULL,
  supplier_reference text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL,
  execution_date date NOT NULL,
  status text NOT NULL DEFAULT 'awaiting_bank_execution' CHECK (status IN ('awaiting_bank_execution','payment_sent','settled','failed','cancelled')),
  created_by text NOT NULL,
  approved_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz NOT NULL DEFAULT now(),
  external_payment_reference text,
  outcome_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_finance_payment_intents_company_status
  ON finance_payment_intents(company_id,status,execution_date);
