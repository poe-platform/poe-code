import {openFuseFile,removeFusePath} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import { FsError } from 'safe-bash-contracts';
import type { SqliteFileSystem } from './safe-fs.js';
import { findSqliteRecord } from './sqlite-pages.js';
import { sqliteRecord } from './sqlite-record.js';
import { writeSqliteFile } from './file-io.js';
import { verifySqliteSnapshot } from './sqlite-snapshot.js';
import { sqliteSourceChunks } from './sqlite-stream.js';

export interface SqliteRecordRewrite {rootPage:number;rowid:bigint;record:ReturnType<typeof sqliteRecord>}

/** Replace equal-sized placeholder records in a CLOSED, exclusively owned
 * private database. The immutable working copy keeps page-chain validation
 * meaningful while destination writes advance its revision. Native indexes,
 * constraints and triggers must be handled by the owning storage operation;
 * this primitive is not a general SQL UPDATE. Failure invalidates the private
 * transaction and must never be followed by canonical publication. */
export async function rewriteSqliteRecords(options: {
 fs: SqliteFileSystem; directory: string; path: string;
 records:AsyncIterable<SqliteRecordRewrite>;signal: AbortSignal;
}): Promise<void> {
 const {fs,directory,path,records,signal}=options;
 signal.throwIfAborted();
 if(!path.startsWith(directory+'/')||path.slice(directory.length+1).includes('/')||!fs.open||!fs.unlink)throw new FsError('EACCES',{path});
 const temporary=directory+'/record-source-'+crypto.randomUUID();
 const errors:unknown[]=[];
 const remember=(error:unknown):void=>{if(!errors.includes(error))errors.push(error);};
 let file: Awaited<ReturnType<typeof openFuseFile>> & {fs: SqliteFileSystem}|undefined;
 let copy: typeof file;
 let created=false;
 try{
  file={...await openFuseFile(fs,path,{access:'readwrite',flag:'r',signal}),fs};
  const retained=file,original=await fs.getattr(retained.ino,retained.fh,{signal});await verifySqliteSnapshot(() => original,original, signal);
  copy={...await openFuseFile(fs,temporary,{access:'readwrite',flag:'wx',signal}),fs};created=true;
  for(let position=0n;position<original.size;){
   signal.throwIfAborted();await verifySqliteSnapshot(() => fs.getattr(retained.ino,retained.fh,{signal,expected:original.revision!}),original, signal);
   const count=Number(original.size-position<16384n?original.size-position:16384n);
   const bytes=await fs.read(file.ino,file.fh,position,count,{signal});
   if(!bytes.length||bytes.length>count)throw new FsError('EIO',{path});
   await writeSqliteFile(copy,bytes,position,signal);position+=BigInt(bytes.length);
  }
  await verifySqliteSnapshot(() => fs.getattr(retained.ino,retained.fh,{signal,expected:original.revision!}),original, signal);
  const source=copy;
  const snapshot:SqliteReadHandle={stat:controls=>fs.getattr(source.ino,source.fh,controls),
   read:(position,count,controls)=>fs.read(source.ino,source.fh,position,Math.min(count,16384),controls),
   async close(){/* This scope owns the handle. */}};
  for await(const {rootPage,rowid,record}of sqliteSourceChunks(records,signal)){
  signal.throwIfAborted();
  const stored=await findSqliteRecord(snapshot,rootPage,rowid,signal);
  if(!stored)throw new FsError('ENOENT',{path,message:'SQLite placeholder record is missing'});
  if(stored.size!==record.size)throw new RangeError('SQLite placeholder record length mismatch');
  const spans=stored.spans()[Symbol.asyncIterator]();
  let span=await spans.next(),offset=0,received=0;
  try{
   for await(const bytes of sqliteSourceChunks(record.bytes(signal),signal)){
    let position=0;
    while(position<bytes.length){
     if(span.done)throw new RangeError('SQLite record exceeds placeholder');
     const count=Math.min(bytes.length-position,span.value.length-offset,16384);
     await writeSqliteFile(file,bytes.subarray(position,position+count),BigInt(span.value.offset+offset),signal);
     received+=count;position+=count;offset+=count;
     if(offset===span.value.length){span=await spans.next();offset=0;}
    }
   }
   if(received!==record.size||!span.done)throw new RangeError('SQLite record length mismatch');
  }finally{await spans.return?.();}
  }
 }catch(error){remember(error);}
 for(const descriptor of [copy,file])if(descriptor)try{await descriptor.release();}catch(error){remember(error);}
 if(created)try{await removeFusePath(fs,temporary);}catch(error){remember(error);}
 if(errors.length===1)throw errors[0];
 if(errors.length)throw new AggregateError(errors,'SQLite record rewrite and cleanup failed');
}
