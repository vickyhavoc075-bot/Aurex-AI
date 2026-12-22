import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

function runRestore(target,backup){
 return new Promise(resolve=>{
  const child=spawn(process.execPath,['scripts/restore-db.js',backup],{cwd:process.cwd(),env:{...process.env,DB_PATH:target},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  child.once('close',code=>resolve({code,stdout,stderr}));
 });
}

test('SQLite backup restore drill restores verified data and preserves the previous database',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'businest-restore-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const target=path.join(directory,'live.sqlite'),backup=path.join(directory,'backup.sqlite');
 const db=new Database(target);
 db.exec('CREATE TABLE drill_records(id INTEGER PRIMARY KEY,value TEXT NOT NULL); INSERT INTO drill_records(value) VALUES(\'before-backup\')');
 await db.backup(backup);
 db.prepare('INSERT INTO drill_records(value) VALUES(?)').run('after-backup');
 db.close();
 const result=await runRestore(target,backup);
 assert.equal(result.code,0,result.stderr);
 const restored=new Database(target,{readonly:true});
 assert.deepEqual(restored.prepare('SELECT value FROM drill_records ORDER BY id').all().map(row=>row.value),['before-backup']);
 assert.equal(restored.pragma('integrity_check',{simple:true}),'ok');
 restored.close();
 const previous=(await fs.readdir(directory)).filter(name=>name.includes('.pre-restore-'));
 assert.equal(previous.length,1,'pre-restore database must be retained');
 const previousDb=new Database(path.join(directory,previous[0]),{readonly:true});
 assert.deepEqual(previousDb.prepare('SELECT value FROM drill_records ORDER BY id').all().map(row=>row.value),['before-backup','after-backup']);
 previousDb.close();
});

test('Invalid SQLite backup is rejected without modifying the live database',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'businest-restore-fail-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const target=path.join(directory,'live.sqlite'),backup=path.join(directory,'corrupt.sqlite');
 const db=new Database(target);db.exec('CREATE TABLE keep_data(value TEXT); INSERT INTO keep_data VALUES(\'preserve-me\')');db.close();
 await fs.writeFile(backup,'not a sqlite database');
 const result=await runRestore(target,backup);
 assert.notEqual(result.code,0);
 const verify=new Database(target,{readonly:true});
 assert.equal(verify.prepare('SELECT value FROM keep_data').get().value,'preserve-me');
 verify.close();
});
