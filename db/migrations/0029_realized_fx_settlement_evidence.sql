-- Preserve realized FX differences and distinguish legacy settlements whose carrying value was not verified.
ALTER TABLE ledger_settlements
  ADD COLUMN IF NOT EXISTS realized_fx_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS realized_fx_direction text NOT NULL DEFAULT 'legacy_unverified';

ALTER TABLE ledger_settlements
  ADD CONSTRAINT ledger_settlements_realized_fx_direction_check
    CHECK (realized_fx_direction IN ('legacy_unverified','none','gain','loss')),
  ADD CONSTRAINT ledger_settlements_realized_fx_amount_check
    CHECK (
      (realized_fx_direction IN ('legacy_unverified','none') AND realized_fx_minor = 0)
      OR (realized_fx_direction IN ('gain','loss') AND realized_fx_minor > 0)
    );

-- Base-currency settlements have no FX exposure and their prior carrying value is unambiguous.
UPDATE ledger_settlements s
SET realized_fx_minor=0,realized_fx_direction='none'
FROM companies c,journal_entries source
WHERE c.id=s.company_id AND source.id=s.source_journal_entry_id AND source.company_id=s.company_id
  AND (source.transaction_currency IS NULL OR upper(source.transaction_currency)=upper(c.base_currency));

-- Existing foreign-currency settlements remain legacy_unverified. New settlements will not
-- silently use their historical settlement amount as the carrying value relieved.
