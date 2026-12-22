ALTER TABLE migration_batches DROP CONSTRAINT IF EXISTS migration_batches_status_check;
ALTER TABLE migration_batches ADD CONSTRAINT migration_batches_status_check
  CHECK(status IN ('review','imported','cancelled','rolled_back'));
ALTER TABLE migration_batch_rows DROP CONSTRAINT IF EXISTS migration_batch_rows_status_check;
ALTER TABLE migration_batch_rows ADD CONSTRAINT migration_batch_rows_status_check
  CHECK(status IN ('valid','invalid','imported','duplicate','rolled_back'));
