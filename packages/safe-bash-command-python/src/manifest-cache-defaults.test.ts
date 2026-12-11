import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import {defaultStorageCacheBytes,IntegerTable,PagedStorage} from '@poe-code/safe-fs/storage';
import {readBackedPythonManifest} from './manifest-backed.js';

test('manifest ordinal index inherits the shared page and table capacities',async t=>{
 const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal;
 const reference=new PagedStorage({fs,cwd:'/',env:{},signal}),table=new IntegerTable(reference);
 const set=IntegerTable.prototype.set,indexes=new Set<IntegerTable>();
 t.mock.method(IntegerTable.prototype,'set',function(this:IntegerTable,...args:Parameters<typeof set>){
  indexes.add(this);return set.apply(this,args);
 });
 const record=['fixture','Name: fixture\nVersion: 1\n','',[],[],null];
 const snapshot=await readBackedPythonManifest(fs,'/',signal,(async function*(){yield new TextEncoder().encode(JSON.stringify({version:3,installed:['fixture==1'],records:[record]}));})());
 try{
  const index=Array.from(indexes).at(-1);assert.ok(index);
  const storage:PagedStorage=Reflect.get(index,'storage');
  assert.equal(Reflect.get(storage,'maxPages'),Math.floor(defaultStorageCacheBytes/Reflect.get(storage,'pageBytes')));
  assert.equal(Reflect.get(index,'maxEntries'),Reflect.get(table,'maxEntries'));
  assert.equal(await snapshot.readRecord(0,0),JSON.stringify(record));
  assert.deepEqual(snapshot.installed,['fixture==1']);
 }finally{await snapshot.close();await reference.close();}
 assert.deepEqual(await readFuseDirectory(fs,'/'),[]);
});

for(const outcome of ['success','cancel','invalid'] as const)test(`manifest index spills and retires caller storage on ${outcome}`,async t=>{
 const fs=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel manifest index');
 const open=t.mock.fn(fs.createAnonymous!.bind(fs)),release=t.mock.method(fs,'release');
 fs.createAnonymous=open;
 const set=IntegerTable.prototype.set,indexes=new Set<IntegerTable>();
 // Constrain real shared stores in the test without adding production tuning options.
 t.mock.method(IntegerTable.prototype,'set',function(this:IntegerTable,...args:Parameters<typeof set>){
  indexes.add(this);Reflect.set(this,'maxEntries',2);Reflect.set(Reflect.get(this,'storage'),'maxPages',1);
  return set.apply(this,args);
 });
 const records=Array.from({length:2048},(_,i)=>['fixture-'+i,'Name: fixture-'+i+'\n😀','',[],[],null]);
 const source=(async function*(){yield new TextEncoder().encode(JSON.stringify({version:3,installed:[],records:outcome==='invalid'?[...records,['invalid']]:records}));})();
 if(outcome==='invalid'){
  await assert.rejects(readBackedPythonManifest(fs,'/',controller.signal,source),{message:'Invalid Python package environment manifest'});
 }else{
  const snapshot=await readBackedPythonManifest(fs,'/',controller.signal,source,false);
  try{
   const index=Array.from(indexes).at(-1);assert.ok(index);
   const storage:PagedStorage=Reflect.get(index,'storage');
   assert.ok(Reflect.get(storage,'descriptor'),'ordinal index spilled to caller storage');
   assert.equal(snapshot.recordCount,records.length);
   if(outcome==='cancel'){
    controller.abort(reason);
    await assert.rejects(snapshot.readRecord(0,0),error=>error===reason);
   }else{
    for(const ordinal of [records.length-1,0,1024,1]){
     assert.equal(await snapshot.readRecord(ordinal,0),JSON.stringify(records[ordinal]));
     assert.equal(await snapshot.readField!(ordinal,1,0),JSON.stringify(records[ordinal]![1]));
    }
   }
  }finally{await snapshot.close();}
 }
 assert.ok(open.mock.callCount()>0);
 assert.equal(release.mock.callCount(),open.mock.callCount());
 assert.deepEqual(await readFuseDirectory(fs,'/'),[]);
});
