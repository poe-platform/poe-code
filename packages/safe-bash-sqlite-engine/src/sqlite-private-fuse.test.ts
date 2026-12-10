import { createMemoryFuseFileSystem, mkdirFusePath, openFuseFile, readFuseDirectory, readFuseFile, removeFusePath, scopeFuseFileSystem, statFusePath } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import { createPrivateSqliteStorage } from './sqlite-private.js';
import { withPrivateSqliteSession } from './sqlite-session.js';
import { withSqliteStatement } from './sqlite-statement.js';

test('private SQLite names retain anonymous native storage without exposing scratch entries', async () => {
 const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/work');const signal=new AbortController().signal;
 const storage=await createPrivateSqliteStorage({fs:memory,directory:'/work',signal,maxFiles:1});
 const path=storage.directory+'/db';const file=await openFuseFile(storage.fs,path,{flag:'wx',access:'readwrite'});
 await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1,2,3]));await file.release();
 assert.deepEqual(await readFuseDirectory(memory, '/work'),[]);
 assert.equal((await statFusePath(storage.fs,path)).size,3n);
 assert.deepEqual(await readFuseFile(storage.fs,path),new Uint8Array([1,2,3]));
 await assert.rejects(openFuseFile(storage.fs,storage.directory+'/other',{flag:'wx'}),{code:'EMFILE'});
 await removeFusePath(storage.fs,path);await assert.rejects(statFusePath(storage.fs,path),{code:'ENOENT'});
 await storage.close();await storage.close();assert.deepEqual(await readFuseDirectory(memory, '/work'),[]);
});

test('anonymous SQLite native transactions commit, roll back and retire after cancellation',async()=>{
 const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/work');const controller=new AbortController();
 const scoped=scopeFuseFileSystem(memory,()=>{},controller.signal);
 const storage=await createPrivateSqliteStorage({fs:scoped,directory:'/work',signal:controller.signal,maxFiles:8});
 try{
 const rows=await withPrivateSqliteSession({fs:storage.fs,directory:storage.directory,path:storage.directory+'/db',signal:controller.signal,maxFileBytes:1048576,maxOpenFiles:8},async session=>{
  await session.execute("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES ('committed'); BEGIN; INSERT INTO sample VALUES ('rolled back'); ROLLBACK;");
  return withSqliteStatement(session.module,{...session,sql:'SELECT value FROM sample',signal:controller.signal},async statement=>{const rows=[];for await(const row of statement.rows([],['text']))rows.push(row);return rows;});
 });assert.deepEqual(rows,[['committed']]);
 controller.abort(new Error('stop'));
 }finally{await storage.close();await scoped.destroy();}
 assert.deepEqual(await readFuseDirectory(memory, '/work'),[]);
});
