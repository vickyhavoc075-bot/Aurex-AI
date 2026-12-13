import fs from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';

const sourceArg=process.argv[2];
const targetEnv=process.env.DB_PATH;
if(!sourceArg||!targetEnv){
  console.error('Usage: DB_PATH=/path/to/aurex.sqlite npm run db:restore -- /path/to/backup.sqlite');
  process.exit(2);
}
const source=path.resolve(sourceArg),target=path.resolve(targetEnv);
if(source===target){console.error('The backup source and live DB_PATH must be different files.');process.exit(2);}
let check;
try{
  const backup=new Database(source,{readonly:true,fileMustExist:true});
  check=backup.pragma('integrity_check',{simple:true});
  backup.close();
}catch(error){console.error('Backup file could not be opened:',error.message);process.exit(1);}
if(check!=='ok'){console.error('Backup integrity check failed:',check);process.exit(1);}
const temporary=target+'.restore-temp';
const timestamp=new Date().toISOString().replace(/[:.]/g,'-');
try{
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.copyFile(source,temporary);
  const verify=new Database(temporary,{readonly:true,fileMustExist:true});
  const result=verify.pragma('integrity_check',{simple:true});
  verify.close();
  if(result!=='ok')throw new Error('Copied restore image failed integrity_check: '+result);
  try{await fs.access(target);await fs.copyFile(target,target+'.pre-restore-'+timestamp)}catch(error){if(error.code!=='ENOENT')throw error;}
  await fs.rename(temporary,target);
  console.log('Database restored from verified backup:',source);
  console.log('Previous database copy, when present, was retained beside DB_PATH with .pre-restore-'+timestamp);
}catch(error){
  try{await fs.unlink(temporary)}catch{}
  console.error('Restore failed:',error.message);
  process.exit(1);
}
