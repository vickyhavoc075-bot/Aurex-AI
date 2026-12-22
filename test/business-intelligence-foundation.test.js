import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../db/migrations/0024_business_intelligence_foundation.sql', import.meta.url), 'utf8');
const expandedScopeMigration = await readFile(new URL('../db/migrations/0027_nine_department_intelligence_scope.sql', import.meta.url), 'utf8');

test('shared business intelligence foundation is tenant-scoped and evidence-backed', () => {
  for (const table of ['business_memory_entries','company_operating_policies','business_decision_simulations','department_agent_runs']) {
    assert.match(migration, new RegExp('CREATE TABLE IF NOT EXISTS '+table));
    const start=migration.indexOf('CREATE TABLE IF NOT EXISTS '+table);
    const end=migration.indexOf(');',start);
    const definition=migration.slice(start,end);
    assert.match(definition,/company_id text NOT NULL REFERENCES companies\(id\)/);
  }
  assert.match(migration,/evidence_json jsonb/);
  assert.match(migration,/input_evidence_json jsonb/);
  assert.match(migration,/visibility_departments text\[\]/);
});

test('company policies require approval before activation and encode enforcement level', () => {
  assert.match(migration,/enforcement text NOT NULL CHECK \(enforcement IN \('hard_block','approval_required','warning'\)\)/);
  assert.match(migration,/CHECK \(status <> 'active' OR \(approved_by IS NOT NULL AND approved_at IS NOT NULL\)\)/);
});

test('workforce foundation includes secure document metadata, shifts and demand forecasts', () => {
  for (const table of ['hr_employee_documents','hr_shift_assignments','hr_capacity_forecasts']) {
    assert.match(migration,new RegExp('CREATE TABLE IF NOT EXISTS '+table));
  }
  assert.match(migration,/storage_key text NOT NULL/);
  assert.match(migration,/checksum_sha256 text NOT NULL/);
  assert.match(migration,/CHECK \(shift_end > shift_start\)/);
  assert.match(migration,/demand_evidence_json jsonb/);
});

test('new cross-department scopes are limited to the three active departments', () => {
  assert.match(migration,/ARRAY\['finance','sales','workforce'\]::text\[\]/);
  assert.match(migration,/affected_departments <@ ARRAY\['finance','sales','workforce'\]::text\[\]/);
});


test('sensitive HR personnel document permission is accepted by the feature permission constraint',async()=>{
  const migration=await readFile(new URL('../db/migrations/0026_hr_personnel_feature_permission.sql',import.meta.url),'utf8');
  assert.match(migration,/hr\.personnel_records/);
  assert.match(migration,/DROP CONSTRAINT IF EXISTS app_user_feature_permissions_feature_key_check/);
});


test('forward migration expands memory, policy and simulation scopes to all nine departments',()=>{
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  for(const department of departments)assert.ok(expandedScopeMigration.includes("'"+department+"'"));
  assert.match(expandedScopeMigration,/business_memory_department_all_check/);
  assert.match(expandedScopeMigration,/company_policy_scope_all_check/);
  assert.match(expandedScopeMigration,/decision_simulation_department_all_check/);
});
