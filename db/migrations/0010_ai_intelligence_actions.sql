-- AI recommendations and approval-gated internal action execution.
CREATE TABLE IF NOT EXISTS ai_action_proposals (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_by text REFERENCES app_users(id),
  action_type text NOT NULL,
  payload_json jsonb NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  rationale text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','executed','failed')),
  approved_by text REFERENCES app_users(id),
  approved_at timestamptz,
  executed_at timestamptz,
  outcome_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_action_proposals_company_status ON ai_action_proposals(company_id,status,created_at DESC);
