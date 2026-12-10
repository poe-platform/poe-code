import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {RustWasmBash} from './index.js';

test('ordinary removal stays separate from explicit Trash through mount and device views', {skip:!WebAssembly.Suspending}, async()=>{
 const {createMemoryFuseFileSystem,createMountFuseFileSystem,createDeviceFuseFileSystem}=await import('../../safe-fs/dist/core.js');
 const backing=createMemoryFuseFileSystem();await mkdirFusePath(backing, '/folder');await writeFuseFile(backing, '/folder/note',new TextEncoder().encode('saved'));
 await writeFuseFile(backing, '/file',new Uint8Array([1]));
 let stored=false;const puts=[];const backend=new Proxy(backing,{get(target,key){
  if(key==='trashPut')return async(parent,name)=>{puts.push('/'+new TextDecoder().decode(name));await target.rename(parent,name,target.root,new TextEncoder().encode('saved'));stored=true;};
  if(key==='trashList')return async()=>stored?[{item:'one',path:'/folder',deletionDate:'2026-11-25T12:00:00'}]:[];
  if(key==='trashRestore')return async(directory,item)=>{assert.equal(item,'one');await target.rename(directory,new TextEncoder().encode('saved'),directory,new TextEncoder().encode('folder'));stored=false;};
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
 const fs=createDeviceFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:'/org',core:backend,readOnly:false}]));
 const shell=new RustWasmBash({fs,cwd:'/org',forceNative:true});
 try{
  assert.equal((await shell.exec('rm /org/file')).exitCode,0);
  assert.deepEqual(puts,[]);
  const removed=await shell.exec('rm -rf /org/folder && trash-list');
  assert.equal(removed.exitCode,0,removed.stderr);assert.deepEqual(puts,[]);assert.equal(removed.stdout,'');
  await assert.rejects(statFusePath(backing, '/file', { followFinal: false }),{code:'ENOENT'});await assert.rejects(statFusePath(backing, '/folder', { followFinal: false }),{code:'ENOENT'});
  await mkdirFusePath(backing, '/folder');await writeFuseFile(backing, '/folder/note',new TextEncoder().encode('saved'));
  const declined=await shell.exec("printf 'n\\n' | rm -ri /org/folder");
  assert.equal(declined.exitCode,0,declined.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, '/folder/note')),'saved');
  const interactive=await shell.exec("printf 'y\\ny\\ny\\n' | rm -ri /org/folder");
  assert.equal(interactive.exitCode,0,interactive.stderr);assert.deepEqual(puts,[]);
  assert.match(interactive.stderr,/descend into directory/);assert.match(interactive.stderr,/remove regular file/);
  await assert.rejects(statFusePath(backing, '/folder', { followFinal: false }),{code:'ENOENT'});
  await mkdirFusePath(backing, '/folder');await writeFuseFile(backing, '/folder/note',new TextEncoder().encode('saved'));
  const trashed=await shell.exec('trash-put /org/folder && trash-list');
  assert.equal(trashed.exitCode,0,trashed.stderr);assert.deepEqual(puts,['/folder']);assert.match(trashed.stdout,/one/);
  const restored=await shell.exec('trash-restore one; cat /org/folder/note');
  assert.equal(restored.exitCode,0,restored.stderr);assert.equal(restored.stdout,'saved');
 }finally{await shell.dispose();}
});
