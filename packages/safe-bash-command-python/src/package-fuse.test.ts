import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryFileSystem} from '@poe-code/safe-fs';
import {toByteSource} from 'safe-bash-contracts';
import {stagePythonPackage} from './package-download.js';
import {createPythonPackageFileManifestStore} from './manifest-file.js';
import {createPythonSourceSnapshot} from './source-snapshot.js';
import {PythonInstallationRoot} from './installation-root.js';

const context=(memory:MemoryFileSystem)=>({fs:memory.fuse!,cwd:'/',signal:new AbortController().signal,env:{},command:'python',args:[],stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}});
test('stages and authenticates bytes through anonymous FUSE storage before publication',async()=>{
 const memory=new MemoryFileSystem();await memory.mkdir('/cache');
 const artifact=await stagePythonPackage(context(memory),'/cache',toByteSource('wheel'),100,undefined,undefined,()=>'/cache/wheel');
 assert.ok(artifact);assert.equal(new TextDecoder().decode(await artifact.read(0,100)),'wheel');
 await artifact.close();assert.equal(new TextDecoder().decode(await memory.readFile('/cache/wheel')),'wheel');
 assert.deepEqual((await memory.readdir('/cache')).map(entry=>entry.name),['wheel']);
});
test('publishes manifests conditionally through FUSE receipts',async()=>{
 const memory=new MemoryFileSystem(),settings={signal:new AbortController().signal};
 const first=createPythonPackageFileManifestStore({fs:memory.fuse!,directory:'/manifests'}),second=createPythonPackageFileManifestStore({fs:memory.fuse!,directory:'/manifests'});
 assert.equal(await first.compareAndSet('scope',undefined,new TextEncoder().encode('[]'),settings),true);
 const old=await first.get('scope',settings),other=await second.get('scope',settings);assert.ok(old);assert.ok(other);
 assert.equal(await second.compareAndSet('scope',other.revision,new TextEncoder().encode('["new"]'),settings),true);
 assert.equal(await first.compareAndSet('scope',old.revision,new TextEncoder().encode('["old"]'),settings),false);
});
test('snapshots retained source entries and retires only its own tree',async()=>{
 const memory=new MemoryFileSystem();await memory.mkdir('/source');await memory.mkdir('/build');await memory.writeFile('/source/file',new TextEncoder().encode('source'));
 const snapshot=await createPythonSourceSnapshot('/source','/build',context(memory));
 assert.equal(new TextDecoder().decode(await memory.readFile(snapshot.path+'/file')),'source');await snapshot.dispose();assert.deepEqual(await memory.readdir('/build'),[]);
 const root=new PythonInstallationRoot(context(memory));const path=await root.path();assert.equal((await memory.stat(path)).type,'directory');await root.close();await assert.rejects(memory.stat(path),{code:'ENOENT'});
});

test('cache publication retains its parent and rejects a replaced destination',async()=>{
 for(const replaceTarget of [false,true]){
  const memory=new MemoryFileSystem();await memory.mkdir('/cache');await memory.writeFile('/cache/wheel',new TextEncoder().encode('old'));
  const core=memory.fuse!,publish=core.publish!;
  core.publish=async(...args)=>{
   if(replaceTarget)await memory.writeFile('/cache/wheel',new TextEncoder().encode('replacement'));
   else{await memory.rename('/cache','/owned');await memory.mkdir('/cache');await memory.writeFile('/cache/wheel',new TextEncoder().encode('replacement'));}
   return publish(...args);
  };
  const staged=stagePythonPackage(context(memory),'/cache',toByteSource('download'),100,undefined,undefined,()=>'/cache/wheel');
  if(replaceTarget)await assert.rejects(staged,{code:'EAGAIN'});
  else{const artifact=await staged;await artifact.close();assert.equal(new TextDecoder().decode(await memory.readFile('/owned/wheel')),'download');}
  assert.equal(new TextDecoder().decode(await memory.readFile('/cache/wheel')),'replacement');
 }
});

test('artifact admission retains both read and retirement failures',async()=>{
 const {openPythonPackageFile}=await import('./package-file.js');
 const memory=new MemoryFileSystem();await memory.writeFile('/wheel',new Uint8Array([1]));
 const readFailure=new Error('artifact read failed'),closeFailure=new Error('artifact release failed');
 const backing=memory.fuse!,fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async()=>{throw readFailure;};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);throw closeFailure;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(openPythonPackageFile({...context(memory),fs},'/wheel',10),(error:unknown)=>error instanceof AggregateError&&error.errors[0]===readFailure&&error.errors[1]===closeFailure);
});
