import { execFileSync } from 'node:child_process';

// Hosted PostgreSQL deployments apply pending, versioned migrations before the
// application accepts traffic. The migration runner prefers DATABASE_URL_UNPOOLED.
if(process.env.DATABASE_URL){
  execFileSync(process.execPath,['scripts/migrate-postgres.js'],{stdio:'inherit',env:process.env});
}
await import('../server.js');
