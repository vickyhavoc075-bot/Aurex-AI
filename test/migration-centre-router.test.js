import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresRouter } from '../routes/postgres-router.js';

test('Migration Centre exposes tenant-scoped batch review and approval endpoints',()=>{
  const db={query:async()=>({rows:[],rowCount:0}),transaction:async work=>work({query:async()=>({rows:[],rowCount:0})})};
  const router=createPostgresRouter({db,accessGateEnabled:false});
  const routes=router.stack.filter(layer=>layer.route).map(layer=>({path:layer.route.path,methods:layer.route.methods}));
  for(const [path,method] of [
    ['/migration/batches','get'],['/migration/batches','post'],
    ['/migration/batches/:id','get'],['/migration/batches/:id/approve','post'],
    ['/migration/batches/:id/cancel','post'],['/migration/batches/:id/rollback','post']
  ])assert.ok(routes.some(route=>route.path===path&&route.methods[method]),path+' '+method+' route is registered');
});

test('Migration Centre approval uses company filters and writes an audit event',async()=>{
  const {readFile}=await import('node:fs/promises');
  const [router,migration,ui,rollbackMigration]=await Promise.all([
    readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8'),
    readFile(new URL('../db/migrations/0030_self_service_migration_centre.sql',import.meta.url),'utf8'),
    readFile(new URL('../public/migration-centre.js',import.meta.url),'utf8'),
    readFile(new URL('../db/migrations/0031_migration_centre_rollback.sql',import.meta.url),'utf8')
  ]);
  assert.match(migration,/FOREIGN KEY\(batch_id,company_id\) REFERENCES migration_batches\(id,company_id\)/);
  assert.match(migration,/UNIQUE\(batch_id,row_number\)/);
  assert.match(router,/WHERE id=\$1 AND company_id=\$2 FOR UPDATE/);
  assert.match(router,/WHERE batch_id=\$1 AND company_id=\$2/);
  assert.match(router,/migration_batch_imported/);
  assert.match(ui,/Approve & import valid rows/);
  assert.match(ui,/Existing records are never overwritten/);
  assert.match(ui,/Rollback imported records/);
  assert.match(router,/migration_batch_rolled_back/);
  assert.match(router,/updated_at=created_at/);
  assert.ok(router.includes('hr_payroll_items WHERE company_id=$1 AND employee_id=$2'));
  assert.match(rollbackMigration,/rolled_back/);
});
