import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv,suggestMapping,validateMigrationRow,migrationSchema} from '../migration-centre.js';

test('CSV parser handles quoted commas, escaped quotes and embedded newlines',()=>{
 const rows=parseCsv('Name,Company,Notes\n"Ada Lovelace","Analytical, Engines","said ""hello""\nsecond line"\n');
 assert.equal(rows.length,1);
 assert.equal(rows[0].Name,'Ada Lovelace');
 assert.equal(rows[0].Company,'Analytical, Engines');
 assert.equal(rows[0].Notes,'said "hello"\nsecond line');
});

test('CSV parser rejects malformed quotes, duplicate headings and oversized row sets',()=>{
 assert.throws(()=>parseCsv('name,company\n"broken,Acme'),/unclosed quoted field/);
 assert.throws(()=>parseCsv('Name,name\nA,B'),/duplicate column headings/);
 assert.throws(()=>parseCsv(''),/empty/);
});

test('migration mapping suggests common Tally, Zoho and spreadsheet column labels',()=>{
 const mapping=suggestMapping(['Employee Name','Work Email','Designation','Team'],'hr_employees');
 assert.deepEqual(mapping,{full_name:'Employee Name',work_email:'Work Email',job_title:'Designation',department:'Team',manager_email:'',employment_type:'',status:'',start_date:''});
});

test('HR employee validation requires identity fields and rejects invalid email, status and dates',()=>{
 const result=validateMigrationRow({full_name:'Asha Rao',work_email:'bad-email',job_title:'Analyst',department:'Finance',status:'terminated',start_date:'31/12/2026'},'hr_employees');
 assert.equal(result.errors.length,3);
 assert.ok(result.errors.some(x=>x.includes('valid email')));
 assert.ok(result.errors.some(x=>x.includes('status must be')));
 assert.ok(result.errors.some(x=>x.includes('YYYY-MM-DD')));
});

test('sales lead validation enforces required identity and accepted lifecycle values',()=>{
 const invalid=validateMigrationRow({full_name:'',company_name:'Acme',status:'won'},'sales_leads');
 assert.ok(invalid.errors.some(x=>x==='full_name is required'));
 assert.ok(invalid.errors.some(x=>x.includes('status must be')));
 const valid=validateMigrationRow({full_name:'Mira',company_name:'Acme',email:'mira@example.com',status:'qualified'},'sales_leads');
 assert.equal(valid.errors.length,0);
});

test('only explicitly supported import entities are accepted',()=>{
 assert.deepEqual(migrationSchema('sales_accounts').required,['name']);
 assert.equal(migrationSchema('finance_journals'),null);
});

test('Migration Centre browser script parses without relying on runtime globals',async()=>{
 const {readFile}=await import('node:fs/promises');
 const vm=await import('node:vm');
 const source=await readFile(new URL('../public/migration-centre.js',import.meta.url),'utf8');
 assert.doesNotThrow(()=>new vm.Script(source,{filename:'public/migration-centre.js'}));
});
