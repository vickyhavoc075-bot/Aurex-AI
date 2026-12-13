import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresRouter } from '../routes/postgres-router.js';

test('PostgreSQL router registers its async Finance and account routes', () => {
  const router=createPostgresRouter({
    db:{query:async()=>({rows:[],rowCount:0}),transaction:async work=>work({query:async()=>({rows:[],rowCount:0})})},
    accessGateEnabled:true,
    documentStorage:{upload:async()=>({}),download:async()=>Buffer.alloc(0),remove:async()=>{}}
  });
  assert.equal(typeof router,'function');
  assert.ok(Array.isArray(router.stack));
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  assert.ok(paths.includes('/auth/login'));
  assert.ok(paths.includes('/ledger/post-transaction'));
  assert.ok(paths.includes('/finance/reports'));
  assert.ok(paths.includes('/company-documents'));
  assert.ok(paths.includes('/budgets'));
});
