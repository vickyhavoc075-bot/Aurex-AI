# Migration Centre rollback

An administrator may roll back a batch after import. Rollback is deliberately conservative:
- Only batches in the imported state can be rolled back.
- A record must still exist in the same company and must not have been edited since import.
- Employee records with leave, attendance, leave-balance, onboarding, performance-review or payroll-item dependencies are protected.
- Sales accounts with contacts or activities are protected.
- Sales leads with activities or a converted opportunity are protected.
- Database foreign-key restrictions provide a final safeguard. The entire rollback runs in one transaction; any unsafe dependency aborts the batch rollback without partial deletion.
- The rollback operation is recorded in the audit trail. Records already absent are marked as rolled back without deleting anything.

A rollback does not reverse downstream activity or financial postings. Such records must be reconciled through their owning department workflows, not removed by the migration tool.
