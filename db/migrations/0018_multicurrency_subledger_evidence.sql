-- Multi-currency source evidence and subledger carrying-value metadata.
-- Journal debit/credit values remain in the company functional currency.
-- Foreign amounts and rates are stored separately so reporting never mixes units.

ALTER TABLE journal_entries
  ADD COLUMN IF NOT EXISTS transaction_currency char(3);
  ADD COLUMN IF NOT EXISTS foreign_total_minor bigint,
  ADD COLUMN IF NOT EXISTS exchange_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS fx_rate_source text,
  ADD COLUMN IF NOT EXISTS fx_rate_date date,
  ADD COLUMN IF NOT EXISTS fx_rate_fetched_at timestamptz;

UPDATE journal_entries SET transaction_currency=currency WHERE transaction_currency IS NULL;
-- Older non-transaction journal writers may omit the optional transaction currency;
-- NULL means the functional currency already stored in currency.

ALTER TABLE journal_entries
  ADD CONSTRAINT journal_entries_foreign_amount_positive
    CHECK (foreign_total_minor IS NULL OR foreign_total_minor > 0),
  ADD CONSTRAINT journal_entries_exchange_rate_positive
    CHECK (exchange_rate IS NULL OR exchange_rate > 0),
  ADD CONSTRAINT journal_entries_fx_evidence_complete
    CHECK (
      (COALESCE(transaction_currency,currency) = currency AND exchange_rate IS NULL AND fx_rate_source IS NULL AND fx_rate_date IS NULL)
      OR
      (transaction_currency <> currency AND foreign_total_minor IS NOT NULL AND exchange_rate IS NOT NULL
        AND fx_rate_source IS NOT NULL AND fx_rate_date IS NOT NULL AND fx_rate_fetched_at IS NOT NULL)
    );

ALTER TABLE ledger_references
  ADD COLUMN IF NOT EXISTS transaction_currency char(3),
  ADD COLUMN IF NOT EXISTS foreign_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS exchange_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS fx_rate_source text,
  ADD COLUMN IF NOT EXISTS fx_rate_date date;

ALTER TABLE ledger_references
  ADD CONSTRAINT ledger_references_foreign_amount_positive
    CHECK (foreign_amount_minor IS NULL OR foreign_amount_minor > 0),
  ADD CONSTRAINT ledger_references_exchange_rate_positive
    CHECK (exchange_rate IS NULL OR exchange_rate > 0);

ALTER TABLE ledger_settlements
  ADD COLUMN IF NOT EXISTS transaction_currency char(3),
  ADD COLUMN IF NOT EXISTS foreign_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS carrying_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS settlement_exchange_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS fx_rate_source text,
  ADD COLUMN IF NOT EXISTS fx_rate_date date;

ALTER TABLE ledger_settlements
  ADD CONSTRAINT ledger_settlements_foreign_amount_positive
    CHECK (foreign_amount_minor IS NULL OR foreign_amount_minor > 0),
  ADD CONSTRAINT ledger_settlements_carrying_amount_positive
    CHECK (carrying_amount_minor IS NULL OR carrying_amount_minor > 0),
  ADD CONSTRAINT ledger_settlements_exchange_rate_positive
    CHECK (settlement_exchange_rate IS NULL OR settlement_exchange_rate > 0);

CREATE INDEX IF NOT EXISTS idx_journal_company_transaction_currency
  ON journal_entries(company_id, transaction_currency, entry_date);
CREATE INDEX IF NOT EXISTS idx_ledger_references_currency
  ON ledger_references(company_id, transaction_currency, party_key);
