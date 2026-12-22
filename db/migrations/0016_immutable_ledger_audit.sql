-- Preserve a tamper-resistant history of accounting and Finance control events.
-- Corrections are represented by a new event; existing events are never rewritten.
CREATE OR REPLACE FUNCTION reject_ledger_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Ledger audit events are append-only; record a compensating event instead.'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS ledger_audit_events_no_update_delete ON ledger_audit_events;
CREATE TRIGGER ledger_audit_events_no_update_delete
BEFORE UPDATE OR DELETE ON ledger_audit_events
FOR EACH ROW EXECUTE FUNCTION reject_ledger_audit_mutation();

DROP TRIGGER IF EXISTS ledger_audit_events_no_truncate ON ledger_audit_events;
CREATE TRIGGER ledger_audit_events_no_truncate
BEFORE TRUNCATE ON ledger_audit_events
FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_audit_mutation();
