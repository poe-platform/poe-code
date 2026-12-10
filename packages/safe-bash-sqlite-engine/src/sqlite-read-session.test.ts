import { readlinkFusePath } from '@poe-code/safe-fs/core';
import { symlinkFusePath } from '@poe-code/safe-fs/core';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import {transactSqlite} from './sqlite-transaction.js';
import {withSqliteStatement} from './sqlite-statement.js';
import {withSqliteReadSession} from './sqlite-read-session.js';

const withoutAccessTime=(stat:Awaited<ReturnType<typeof statFusePath>>)=>({...stat,atimeNs:0});
const signal=new AbortController().signal;
const limits={maxFileBytes:1048576,maxIndexBytes:1048576,maxOpenFiles:16};

test('read sessions query attached snapshots without publishing canonical changes',async()=>{
 const fs=createMemoryFuseFileSystem();
 for(const path of ['/main','/other'])await transactSqlite({fs: fs,path,signal,...limits},session=>session.execute("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES ('original')"));
 const before=await Promise.all(['/main','/other'].map(async path=>withoutAccessTime(await statFusePath(fs, path))));
 const result=await withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits,attachments:[{alias:'other',path:'/other'}]},async session=>{
  return withSqliteStatement(session.module,{...session,signal,sql:'SELECT a.value,b.value FROM sample a JOIN other.sample b'},async query=>{
   const rows=[];for await(const row of query.rows([],['text','text']))rows.push(row);return rows;
  });
 });
 assert.deepEqual(result,[['original','original']]);
 assert.deepEqual(await Promise.all(['/main','/other'].map(async path=>withoutAccessTime(await statFusePath(fs, path)))),before);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main','other']);
});

test('read snapshots preserve WAL files and committed rows',async()=>{
 const {default:fixture}=await import('./fixtures/sqlite-wal-records.json',{with:{type:'json'}});
 for(const variant of fixture.variants){
  const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/main', Buffer.from(fixture.database,'base64'));await writeFuseFile(fs, '/main-wal', Buffer.from(variant.wal,'base64'));
  const original=withoutAccessTime(await statFusePath(fs, '/main')),wal=withoutAccessTime(await statFusePath(fs, '/main-wal'));
  const result=await withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits},session=>withSqliteStatement(session.module,{...session,signal,sql:'SELECT id,content FROM schemas ORDER BY id'},async query=>{
   const rows=[];for await(const row of query.rows([],['text','text']))rows.push(row);return rows;
  }));
  assert.deepEqual(result,variant.rows);assert.deepEqual(withoutAccessTime(await statFusePath(fs, '/main')),original);assert.deepEqual(withoutAccessTime(await statFusePath(fs, '/main-wal')),wal);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main','main-wal']);
 }
});

test('failed attachment acquisition retires all private snapshots',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},session=>session.execute('CREATE TABLE sample(value)'));
 await assert.rejects(withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits,attachments:[{alias:'missing',path:'/absent'}]},async()=>{}),{code:'ENOENT'});
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main']);
});

test('snapshot queries cannot publish writes and retire after cancellation',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},session=>session.execute("CREATE TABLE sample(value); INSERT INTO sample VALUES ('original')"));
 const original=await readFuseFile(fs, '/main');
 await assert.rejects(withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits},session=>session.execute("UPDATE sample SET value='changed'")));
 const controller=new AbortController();
 await assert.rejects(withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal:controller.signal,...limits},async()=>{controller.abort(new Error('cancel snapshot'));}),/cancel snapshot/);
 assert.deepEqual(await readFuseFile(fs, '/main'),original);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main']);
});

test('read sessions bound source reads and retain an immutable snapshot after acquisition',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},session=>session.execute("CREATE TABLE sample(value); INSERT INTO sample VALUES ('original')"));
 let reads=0;
 const core=fs;
 const view=new Proxy(core,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof core.read>)=>{assert.ok(args[3]<=16384);reads++;return core.read(...args);};
  const value:unknown=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const rows=await withSqliteReadSession({fs:view,path:'/main',directory:'/',signal,...limits},async session=>{
  await writeFuseFile(fs, '/main', new Uint8Array([7]));
  return withSqliteStatement(session.module,{...session,signal,sql:'SELECT value FROM sample'},async query=>{const values=[];for await(const row of query.rows([],['text']))values.push(row);return values;});
 });
 assert.ok(reads>0);assert.deepEqual(rows,[['original']]);assert.deepEqual(await readFuseFile(fs, '/main'),new Uint8Array([7]));
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main']);
});
test('visible attached filenames recover hot journals only inside retained snapshots',async()=>{
 const {withPrivateSqliteSession}=await import('./sqlite-session.js');
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/private');let database!:Uint8Array,journal!:Uint8Array;
 await withPrivateSqliteSession({fs: fs,directory:'/private',path:'/private/database',signal,...limits},async session=>{
  await session.execute('PRAGMA page_size=512; PRAGMA cache_size=2; CREATE TABLE sample(value); WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<100) INSERT INTO sample SELECT zeroblob(1000) FROM n;');
  await session.execute('BEGIN IMMEDIATE; UPDATE sample SET value=zeroblob(1100);');
  database=await readFuseFile(fs, '/private/database');journal=await readFuseFile(fs, '/private/database-journal');
  await session.execute('ROLLBACK');
 });
 await writeFuseFile(fs, '/recovery', database);await writeFuseFile(fs, '/recovery-journal', journal);
 await transactSqlite({fs: fs,path:'/main',signal,...limits},session=>session.execute('CREATE TABLE empty(value)'));
 const actual=await withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits,attachments:[{alias:'recovered',path:'/recovery'},{alias:'again',path:'/recovery'}]},session=>withSqliteStatement(session.module,{...session,signal,sql:'SELECT count(*),sum(length(value)) FROM again.sample'},async statement=>{
  const rows=[];for await(const row of statement.rows([],['integer','integer']))rows.push(row);return rows;
 }));
 assert.deepEqual(actual,[[100n,100000n]]);assert.deepEqual(await readFuseFile(fs, '/recovery'),database);assert.deepEqual(await readFuseFile(fs, '/recovery-journal'),journal);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main','private','recovery','recovery-journal']);
});
test('read snapshots reject symlinked WAL files as native SQLite does',async()=>{
 const {default:fixture}=await import('./fixtures/sqlite-wal-records.json',{with:{type:'json'}});
 const variant=fixture.variants[0]!;const fs=createMemoryFuseFileSystem();
 await writeFuseFile(fs, '/main', Buffer.from(fixture.database,'base64'));await writeFuseFile(fs, '/wal-bytes', Buffer.from(variant.wal,'base64'));await symlinkFusePath(fs, '/wal-bytes', '/main-wal');
 const original=await readFuseFile(fs, '/main'),wal=await readFuseFile(fs, '/wal-bytes');
 await assert.rejects(withSqliteReadSession({fs: fs,path:'/main',directory:'/',signal,...limits},async()=>{assert.fail('native SQLite rejects a symlinked WAL');}),{code:'ENOTSUP'});
 assert.deepEqual(await readFuseFile(fs, '/main'),original);assert.deepEqual(await readFuseFile(fs, '/wal-bytes'),wal);assert.equal(await readlinkFusePath(fs, '/main-wal'),'/wal-bytes');
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['main','main-wal','wal-bytes']);
});
