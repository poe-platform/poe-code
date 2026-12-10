import {openFuseFile,removeFusePath} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import {FsError,type ByteSource} from 'safe-bash-contracts';
import type {SqliteFileSystem} from './safe-fs.js';
import {findSqliteRecord,type SqliteRecordSource} from './sqlite-pages.js';
import {writeSqliteFile} from './file-io.js';
import {verifySqliteSnapshot} from './sqlite-snapshot.js';

export interface SqliteEditSnapshot {
 findRecord(rootPage:number,rowid:bigint,match?:'exact'|'at-or-after'):Promise<(SqliteRecordSource & {readonly rowid:bigint})|undefined>;
}

/** Keep a bounded-I/O immutable copy while a private destination is edited.
 * Every field stream is scoped to the callback; admitted reads drain on exit. */
export async function withSqliteEditSnapshot<T>(options:{fs:SqliteFileSystem;directory:string;path:string;signal:AbortSignal},operation:(snapshot:SqliteEditSnapshot)=>Promise<T>):Promise<T>{
 const {fs,directory,path,signal}=options;
 if(!fs.open||!fs.unlink||!path.startsWith(directory+'/')||path.slice(directory.length+1).includes('/'))throw new FsError('EACCES',{path});
 const temporary=directory+'/edit-source-'+crypto.randomUUID();
 let source:Awaited<ReturnType<typeof openFuseFile>> & {fs: SqliteFileSystem}|undefined,copy:typeof source,created=false,active=true,pending:Promise<unknown>|undefined,value!:T;
 const errors:unknown[]=[];
 const remember=(error:unknown):void=>{if(!errors.includes(error))errors.push(error);};
 const run=<V>(action:()=>Promise<V>):Promise<V>=>{
  if(!active)return Promise.reject(new FsError('EBADF',{message:'SQLite edit snapshot is closed'}));
  if(pending){const error=new FsError('EBUSY',{message:'SQLite snapshot reads must be serialized'});remember(error);return Promise.reject(error);}
  if(errors.length)return Promise.reject(errors[0]);
  const task=Promise.resolve().then(()=>{signal.throwIfAborted();return action();});pending=task;
  void task.then(()=>{pending=undefined;},error=>{pending=undefined;remember(error);});return task;
 };
 try{
  signal.throwIfAborted();
  source={...await openFuseFile(fs,path,{access:'read',flag:'r',signal}),fs};
  const retained=source,expected=await fs.getattr(retained.ino,retained.fh,{signal});await verifySqliteSnapshot(() => expected,expected, signal);
  copy={...await openFuseFile(fs,temporary,{access:'readwrite',flag:'wx',signal}),fs};created=true;
  for(let position=0n;position<expected.size;){
   signal.throwIfAborted();await verifySqliteSnapshot(() => fs.getattr(retained.ino,retained.fh,{signal,expected:expected.revision!}),expected, signal);
   const count=Number(expected.size-position<16384n?expected.size-position:16384n);
   const bytes=await fs.read(source.ino,source.fh,position,count,{signal});
   if(!bytes.length||bytes.length>count)throw new FsError('EIO',{path});
   await writeSqliteFile(copy,bytes,position,signal);position+=BigInt(bytes.length);
  }
  await verifySqliteSnapshot(() => fs.getattr(retained.ino,retained.fh,{signal,expected:expected.revision!}),expected, signal);
  await source.release();source=undefined;
  const file=copy;
  const snapshot:SqliteReadHandle={stat:controls=>fs.getattr(file.ino,file.fh,controls),
   read:(position,count,controls)=>fs.read(file.ino,file.fh,position,Math.min(count,16384),controls),
   async close(){/* This scope owns the handle. */}};
  value=await operation({findRecord(rootPage,rowid,match='exact'){return run(async()=>{
   const record=await findSqliteRecord(snapshot,rootPage,rowid,signal,match);
   if(!record)return undefined;
   return {size:record.size,rowid:record.rowid,bytes(offset=0,length=record.size-offset):ByteSource{
    const iterator=record.bytes(offset,length)[Symbol.asyncIterator]();
    return {[Symbol.asyncIterator](){return {
     next(){return run(()=>iterator.next());},
     return(){return run(async()=>iterator.return?iterator.return():{done:true as const,value:undefined});},
    };}};
   }};
  });}});
 }catch(error){remember(error);}
 active=false;
 if(pending)try{await pending;}catch(error){remember(error);}
 for(const file of [source,copy])if(file)try{await file.release();}catch(error){remember(error);}
 if(created)try{await removeFusePath(fs,temporary);}catch(error){remember(error);}
 if(errors.length===1)throw errors[0];
 if(errors.length)throw new AggregateError(errors,'SQLite edit snapshot and cleanup failed');
 return value;
}
