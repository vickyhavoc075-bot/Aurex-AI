ALTER TABLE ai_action_proposals
  ADD CONSTRAINT ai_action_created_by_company_fk
    FOREIGN KEY(created_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT,
  ADD CONSTRAINT ai_action_approved_by_company_fk
    FOREIGN KEY(approved_by,company_id) REFERENCES app_users(id,company_id) ON DELETE RESTRICT;
