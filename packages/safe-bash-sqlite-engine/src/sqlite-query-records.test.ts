import { readlinkFusePath } from '@poe-code/safe-fs/core';
import { symlinkFusePath, removeFusePath } from '@poe-code/safe-fs/core';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import {transactSqlite} from './sqlite-transaction.js';
import {withSqliteQueryRecords} from './sqlite-query-records.js';
const limits={maxFileBytes:8*1024*1024,maxIndexBytes:1024*1024,maxOpenFiles:16};
const signal=new AbortController().signal;
// Recorded SQLite 3.53.0 reference: both SELECT 1; and SELECT 1 -- comment
// exit 0 with stdout "1\n" (source 4525003a53a7fc63ca75c59b22c79608659ca12f0131f52c18637f829977f20b).
// Recorded SQLite 3.45.1 and bundled 3.53.0 also yield [1] for terminated
// SELECT/VALUES/WITH queries followed by line or block comments.
for(const encoding of ['UTF-8','UTF-16le','UTF-16be'])for(const sql of [
 'SELECT 1',
 'SELECT 1;',
 'SELECT 1; \t\r\n',
 'SELECT 1; -- note',
 'SELECT 1; /* note */',
 'SELECT 1; -- note\rSELECT 2',
 'SELECT 1; -- note\n /* SELECT 2; */ -- final',
 'SELECT 1; /* unterminated',
 'SELECT 1; /*/',
 'SELECT 1; /***/ /* ; \' -- 界 */',
 'SELECT 1 -- comment',
 'SELECT 1 -- comment\n',
 'SELECT 1 -- ; still a comment',
 'SELECT 1 /* ; */;',
 'SELECT 1 /* final comment',
 'WITH value(n) AS (SELECT 1) SELECT n FROM value;',
 'WITH value(n) AS (SELECT 1) SELECT n FROM value -- comment',
 'WITH q(v) AS (SELECT 1) SELECT v FROM q; /* note */',
 'VALUES(1);',
 'VALUES(1) -- comment',
 'VALUES(1); -- note',
 "SELECT CASE WHEN ';--' = ';--' THEN 1 END;",
 'SELECT 1 AS "界;--";',
])test('staged queries preserve '+encoding+' single-query boundaries: '+JSON.stringify(sql),async()=>{
 const fs=createMemoryFuseFileSystem();
 await transactSqlite({fs,path:'/main',signal,...limits},s=>s.execute("PRAGMA encoding='"+encoding+"'; CREATE TABLE sample(id INTEGER)"));
 const before=await readFuseFile(fs,'/main');
 const actual:unknown[]=[];let admitted=false;
 try{
  await withSqliteQueryRecords({fs,path:'/main',directory:'/',signal,...limits,sql},async rows=>{
   admitted=true;for await(const row of rows)actual.push(row);
  });
  assert.equal(admitted,true);assert.deepEqual(actual,[[1n]]);
 }finally{
  assert.deepEqual(await readFuseFile(fs,'/main'),before);
  assert.deepEqual((await readFuseDirectory(fs,'/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
 }
});
test('upstream math functions match recorded SQLite ENABLE_MATH_FUNCTIONS results',async()=>{
 const fs=createMemoryFuseFileSystem();
 await transactSqlite({fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 // SQLite 3.45.0 with SQLITE_ENABLE_MATH_FUNCTIONS; no native reference process.
 for(const [sql,expected]of [
  ['SELECT sqrt(9),power(2,3),pi()>3',[3,8,1n]],
  ['SELECT sqrt(-1),power(-2,0.5),acos(2),ln(0),log(-1),sqrt(NULL),sqrt(\'invalid\')',[null,null,null,null,null,null,null]],
  ["SELECT sqlite_compileoption_used('ENABLE_MATH_FUNCTIONS')",[1n]],
 ] as const){
  const actual:unknown[]=[];
  await withSqliteQueryRecords({fs,path:'/main',directory:'/',signal,...limits,sql},async rows=>{
   for await(const row of rows)actual.push(row);
  });
  assert.deepEqual(actual,[expected]);
 }
});
test('query results stream large mixed fields from caller storage and preserve attached sources',async()=>{
 const fs=createMemoryFuseFileSystem();
 for(const path of ['/main','/other'])await transactSqlite({fs: fs,path,signal,...limits},s=>s.execute("CREATE TABLE sample(id INTEGER,content TEXT); INSERT INTO sample VALUES(7,'original')"));
 const before=await Promise.all(['/main','/other'].map(path=>readFuseFile(fs, path)));
 let rows=0;
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,attachments:[{alias:'other',path:'/other'}],sql:"SELECT a.id,b.content,zeroblob(1048577),NULL,1.5 FROM sample a JOIN other.sample b"},async values=>{
  for await(const row of values){
   rows++;assert.equal(row[0],7n);assert.equal(row[3],null);assert.equal(row[4],1.5);
   for(const [index,expected]of [[1,8],[2,1048577]]){
    const value=row[index!]!;assert.equal(typeof value,'object');assert.ok(value&&typeof value==='object');
    assert.equal(value.size,expected);let size=0;
    for await(const part of value.bytes){assert.ok(part.length<=65536);size+=part.length;}
    assert.equal(size,expected);
   }
  }
 });
 assert.equal(rows,1);assert.deepEqual(await Promise.all(['/main','/other'].map(path=>readFuseFile(fs, path))),before);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main','other']);
});
test('early query consumer failure preserves its reason and cleans private results',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const reason=new Error('consumer stopped');
 await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT 1'},async rows=>{for await(const ignored of rows)throw reason;}),error=>error===reason);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
for(const sql of [
 'SELECT 1); SELECT 2 --','SELECT 1); --','SELECT 1; SELECT 2',
 'SELECT 1; -- comment\nSELECT 2','SELECT 1; /* comment */ SELECT 2',
 'SELECT 1; /* outer /* inner */ SELECT 2 */','SELECT 1; /* comment */ DELETE FROM sample',
 'SELECT 1;;','SELECT 1; /* comment */;','SELECT 1; /*','SELECT 1; /','SELECT 1; -',
 "SELECT 1; '/* quoted */'",'SELECT 1; "-- quoted"',
 'DELETE FROM sample','UPDATE sample SET id=1 RETURNING id','DELETE FROM sample RETURNING id',
 'INSERT INTO sample VALUES(1) RETURNING id','WITH value(n) AS (SELECT 1) DELETE FROM sample RETURNING id',
 'DELETE FROM sample RETURNING id; -- note','UPDATE sample SET id=1 RETURNING id; /* note */',
 'PRAGMA query_only','EXPLAIN SELECT 1','BEGIN',
])test('query input cannot escape its SELECT: '+sql,async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const before=await readFuseFile(fs,'/main');
 let admitted=false;
 await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql},async()=>{admitted=true;}));
 assert.equal(admitted,false);assert.deepEqual(await readFuseFile(fs,'/main'),before);
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
test('query metadata preserves duplicate names and original column order',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT 1 AS id,2 AS content,3 AS content'},async(rows,columns)=>{
  assert.deepEqual(columns,['id','content','content']);
  for await(const row of rows)assert.deepEqual(row,[1n,2n,3n]);
 });
});
test('computed queries yield to cancellation and retire snapshots before rejection',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const controller=new AbortController(),reason=new Error('stop computed query');
 const timer=setTimeout(()=>controller.abort(reason),25);
 try{
  await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal:controller.signal,...limits,sql:'WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n<1000000000) SELECT sum(n) FROM numbers'},async()=>{}),error=>error===reason);
 }finally{clearTimeout(timer);}
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
test('escaped query field sources fail after the callback returns',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 let escaped:AsyncIterable<Uint8Array>|undefined;
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:"SELECT 'borrowed'"},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');escaped=field.bytes;break;}});
 await assert.rejects(async()=>{for await(const ignored of escaped!)assert.fail('escaped bytes');},{code:'EBADF'});
});
test('querying the source schema does not observe the result table',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const names:string[]=[];
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT name FROM sqlite_schema'},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');let name='';for await(const bytes of field.bytes)name+=new TextDecoder().decode(bytes);names.push(name);}});
 assert.deepEqual(names,['sample']);
});
for(const encoding of ['UTF-16le','UTF-16be'])test('query fields from '+encoding+' databases are exposed as UTF-8',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute("PRAGMA encoding='"+encoding+"'; CREATE TABLE sample(content TEXT); INSERT INTO sample VALUES ('界🙂')"));
 let value='';
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT content FROM sample'},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');let size=0;for await(const bytes of field.bytes){size+=bytes.length;value+=new TextDecoder().decode(bytes);}assert.equal(size,field.size);}});
 assert.equal(value,'界🙂');
});
test('query diagnostics retain SQLite syntax and missing-table explanations',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 for(const [sql,message]of [['SELECT * FROM missing','no such table: missing'],['SELECT FROM sample','syntax error']])await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:sql!},async()=>{}),error=>error instanceof Error&&error.message.includes(message!));
});
test('result staging preserves query value types without inferred column affinity',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute("CREATE TABLE sample(id INTEGER); INSERT INTO sample VALUES(7)"));
 const values:unknown[]=[];
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:"SELECT id FROM sample UNION ALL SELECT '001'"},async rows=>{for await(const row of rows){const field=row[0];if(field&&typeof field==='object'){let text='';for await(const bytes of field.bytes)text+=new TextDecoder().decode(bytes);values.push(text);}else values.push(field);}});
 assert.deepEqual(values,[7n,'001']);
});

test('query staging is absent from the native attachment namespace',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const names:string[]=[];
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT name FROM pragma_database_list'},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');let name='';for await(const bytes of field.bytes)name+=new TextDecoder().decode(bytes);names.push(name);}});
 assert.deepEqual(names,['main']);
});
test('query staging preserves all ten native attachment slots',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const attachments=Array.from({length:10},(_,index)=>({alias:'db'+index,path:'/main'}));
 const values:unknown[]=[];
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,attachments,sql:'SELECT count(*) FROM pragma_database_list'},async rows=>{for await(const row of rows)values.push(row[0]);});
 assert.deepEqual(values,[11n]);
});
test('result spool budget failure precedes the consumer and retires caller files',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 let admitted=false;
 await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,maxFileBytes:16384,sql:'SELECT zeroblob(16384)'},async()=>{admitted=true;}),{code:'EFBIG'});
 assert.equal(admitted,false);assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
test('late native query failure does not publish partial staged results',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 let admitted=false;
 await assert.rejects(withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,sql:'SELECT 1 UNION ALL SELECT abs(-9223372036854775808)'},async()=>{admitted=true;}),/integer overflow/);
 assert.equal(admitted,false);assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
test('staged query fields reject changes to their retained caller snapshot',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const core=fs;let spool:Awaited<ReturnType<NonNullable<typeof core.createAnonymous>>>|undefined;
 const view=new Proxy(core,{get(target,key){
  if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof core.createAnonymous>>)=>{spool=await core.createAnonymous!(...args);return spool;};
  const value:unknown=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await withSqliteQueryRecords({fs:view,path:'/main',directory:'/',signal,...limits,sql:"SELECT 'unchanged'"},async rows=>{
  for await(const row of rows){
   const field=row[0];assert.ok(field&&typeof field==='object');
   assert.ok(spool);const stat=await core.getattr(spool.ino,spool.fh,{signal});
   await core.write!(spool.ino,spool.fh,stat.size-1n,Uint8Array.of(120),{signal});
   await assert.rejects(async()=>{for await(const ignored of field.bytes){ /* Observe the retained version before exposing bytes. */ }},{code:'EBUSY'});
  }
 });
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(e=>new TextDecoder().decode(e.name)).sort(),['main']);
});
test('database filenames preserve caller paths, including repeated attached sources',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 await mkdirFusePath(fs, '/nested');await transactSqlite({fs: fs,path:'/nested/界.db',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 const actual:string[][]=[];
 await withSqliteQueryRecords({fs: fs,path:'/main',directory:'/',signal,...limits,attachments:[{alias:'other',path:'/nested/界.db'},{alias:'again',path:'/main'}],sql:'SELECT name,file FROM pragma_database_list'},async rows=>{
  for await(const row of rows){const values:string[]=[];for(const field of row){assert.ok(field&&typeof field==='object');let value='';for await(const bytes of field.bytes)value+=new TextDecoder().decode(bytes);values.push(value);}actual.push(values);}
 });
 assert.deepEqual(actual,[['main','/main'],['other','/nested/界.db'],['again','/main']]);
});
test('database filenames use the retained source resolution through symlinked directories',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/actual');await transactSqlite({fs: fs,path:'/actual/main',signal,...limits},s=>s.execute('CREATE TABLE sample(id INTEGER)'));
 await symlinkFusePath(fs, '/actual', '/alias');let filename='';
 await withSqliteQueryRecords({fs: fs,path:'/alias/main',directory:'/',signal,...limits,sql:'SELECT file FROM pragma_database_list'},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');for await(const bytes of field.bytes)filename+=new TextDecoder().decode(bytes);}});
 assert.equal(filename,'/actual/main');
});
test('query sources follow final symlinks with canonical filenames',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/actual',signal,...limits},s=>s.execute("CREATE TABLE sample(value); INSERT INTO sample VALUES ('original')"));
 await symlinkFusePath(fs, '/actual', '/link');const before=await readFuseFile(fs, '/actual');
 const values:string[]=[];
 await withSqliteQueryRecords({fs: fs,path:'/link',directory:'/',signal,...limits,attachments:[{alias:'again',path:'/link'}],sql:'SELECT file FROM pragma_database_list UNION ALL SELECT value FROM again.sample'},async rows=>{for await(const row of rows){const field=row[0];assert.ok(field&&typeof field==='object');let value='';for await(const bytes of field.bytes)value+=new TextDecoder().decode(bytes);values.push(value);}});
 assert.deepEqual(values,['/actual','/actual','original']);assert.equal(await readlinkFusePath(fs, '/link'),'/actual');assert.deepEqual(await readFuseFile(fs, '/actual'),before);
});
test('retargeted final source symlinks fail before copying bytes or exposing rows',async()=>{
 const fs=createMemoryFuseFileSystem();for(const path of ['/actual','/other'])await transactSqlite({fs: fs,path,signal,...limits},s=>s.execute('CREATE TABLE sample(value)'));
 await symlinkFusePath(fs, '/actual', '/link');let changed=false,reads=0,admitted=false;
 const core=fs;
 const view=new Proxy(core,{get(target,key){
  if(key==='open')return async(...args:Parameters<typeof core.open>)=>{
   const handle=await core.open(...args);
   if(!changed){changed=true;await removeFusePath(fs, '/link');await symlinkFusePath(fs, '/other', '/link');}
   return handle;
  };
  if(key==='read')return async(...args:Parameters<typeof core.read>)=>{reads++;return core.read(...args);};
  const value:unknown=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(withSqliteQueryRecords({fs:view,path:'/link',directory:'/',signal,...limits,sql:'SELECT 1'},async()=>{admitted=true;}));
 assert.equal(changed,true);assert.equal(reads,0);assert.equal(admitted,false);assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['actual','link','other']);
});
test('final source symlinks require atomic native entry-set guards',async()=>{
 const fs=createMemoryFuseFileSystem();await transactSqlite({fs: fs,path:'/actual',signal,...limits},s=>s.execute('CREATE TABLE sample(value)'));
 await symlinkFusePath(fs, '/actual', '/link');
 const view={...fs};delete view.checkEntries;
 await assert.rejects(withSqliteQueryRecords({fs:view,path:'/link',directory:'/',signal,...limits,sql:'SELECT 1'},async()=>{assert.fail('unguarded source');}),{code:'ENOTSUP'});
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)).sort(),['actual','link']);
});
