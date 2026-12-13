import fs from 'node:fs/promises';
import path from 'node:path';

export function startDatabaseBackup(db,{databasePath,backupDirectory=process.env.BACKUP_DIR,intervalMs=24*60*60*1000,retain=14,onError=()=>{}}={}){
  const enabled=Boolean(databasePath&&databasePath!==':memory:');
  const directory=backupDirectory?path.resolve(backupDirectory):enabled?path.join(path.dirname(path.resolve(databasePath)),'backups'):null;
  const state={enabled,directory,lastSuccessAt:null,lastError:null,latestFile:null,retained:retain};
  let active=null,timer=null;
  async function runNow(){
    if(!enabled)return {...state,reason:'A persistent DB_PATH is required before backups can run.'};
    if(active)return active;
    active=(async()=>{
      try{
        await fs.mkdir(directory,{recursive:true});
        const stamp=new Date().toISOString().replace(/[:.]/g,'-');
        const file=path.join(directory,'aurex-'+stamp+'.sqlite');
        await db.backup(file);
        state.lastSuccessAt=new Date().toISOString();
        state.latestFile=file;
        state.lastError=null;
        const entries=await fs.readdir(directory,{withFileTypes:true});
        const backups=[];
        for(const entry of entries){
          if(!entry.isFile()||!/^aurex-.*\.sqlite$/.test(entry.name))continue;
          const full=path.join(directory,entry.name),info=await fs.stat(full);
          backups.push({path:full,mtime:info.mtimeMs});
        }
        backups.sort((a,b)=>b.mtime-a.mtime);
        await Promise.all(backups.slice(retain).map(item=>fs.unlink(item.path).catch(()=>{})));
        return {...state};
      }catch(error){
        state.lastError=String(error?.message||error);
        onError(error);
        return {...state};
      }finally{active=null;}
    })();
    return active;
  }
  if(enabled){
    void runNow();
    timer=setInterval(()=>{void runNow()},intervalMs);
    timer.unref?.();
  }
  return {
    runNow,
    getStatus:()=>({...state}),
    stop:()=>{if(timer)clearInterval(timer);timer=null;}
  };
}
