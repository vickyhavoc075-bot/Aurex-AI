import { spawnSync } from 'node:child_process';

if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
  const migration = spawnSync(process.execPath, ['scripts/migrate-postgres.js'], {
    stdio: 'inherit',
    env: process.env
  });
  if (migration.error) {
    console.error('PostgreSQL migrations could not start:', migration.error.message);
    process.exit(1);
  }
  if (migration.status !== 0) {
    process.exit(migration.status ?? 1);
  }
}

await import('../server.js');
