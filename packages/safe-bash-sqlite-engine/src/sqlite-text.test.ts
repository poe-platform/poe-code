import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem,mkdirFusePath} from '@poe-code/safe-fs/core';
import {withPrivateSqliteSession} from './sqlite-session.js';
import {withSqliteStatement} from './sqlite-statement.js';
import {transactSqlite} from './sqlite-transaction.js';
import {withSqliteQueryRecords} from './sqlite-query-records.js';

const limits={maxFileBytes:1048576,maxIndexBytes:1048576,maxOpenFiles:16};
const signal=new AbortController().signal;
for(const encoding of ['UTF-8','UTF-16le','UTF-16be']) {
 for(const value of ['plain','界🙂','\ufeffmemo','x\ufeffmemo','\ufeff','\0hello'])test(encoding+' scalar text preserves '+JSON.stringify(value),async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,'/private');
  await withPrivateSqliteSession({fs,directory:'/private',path:'/private/main',signal,...limits},async session=>{
   await session.execute(`PRAGMA encoding='${encoding}'; CREATE TABLE t(value TEXT)`);
   await withSqliteStatement(session.module,{...session,signal,sql:'INSERT INTO t VALUES(?)'},async statement=>{
    for await(const row of statement.rows([value],[]))assert.fail(String(row));
   });
   await withSqliteStatement(session.module,{...session,signal,sql:'SELECT value FROM t'},async statement=>{
    const rows=[];for await(const row of statement.rows([],['text']))rows.push(row);
    assert.deepEqual(rows,[[value]]);
   });
  });
 });
 for(const column of ['memo','\ufeffmemo','x\ufeffmemo'])test(encoding+' staged column preserves '+JSON.stringify(column),async()=>{
  const fs=createMemoryFuseFileSystem();
  await transactSqlite({fs,path:'/main',signal,...limits},s=>s.execute(`PRAGMA encoding='${encoding}'; CREATE TABLE t(value TEXT); INSERT INTO t VALUES(char(65279)||'memo')`));
  await withSqliteQueryRecords({fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT value AS "'+column+'" FROM t'},async(rows,columns)=>{
   const actual=[];
   for await(const row of rows){
    const field=row[0];assert.ok(field&&typeof field==='object');
    assert.equal(field.type,'text');assert.equal(field.size,7);
    const bytes=[];for await(const chunk of field.bytes)bytes.push(...chunk);actual.push(bytes);
   }
   assert.deepEqual(actual,[[239,187,191,109,101,109,111]]);
   assert.deepEqual(columns,[column]);
  });
 });
}
