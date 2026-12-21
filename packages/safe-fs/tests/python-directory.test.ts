import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import {expect,it,vi} from 'vitest';
import {createMemoryFuseFileSystem} from '../src/fs/memory/index.js';
import {PythonFileSystem} from '../src/python/index.js';
import {PythonDirectory} from '../src/python/directory.js';
import {PythonStatTranslator} from '../src/python/stat.js';
import {FsError} from '../src/contracts/errors.js';
import {linkFusePath,mkdirFusePath,renameFusePath,symlinkFusePath,removeFusePath} from '../src/fs/fuse-path-mutations.js';
import {resolveFusePath} from '../src/fs/fuse-runtime.js';

it('directory metadata avoids retained child lookups and preserves canonical aliases, symlinks and replacements',async()=>{
 const memory=createMemoryFuseFileSystem();
 await mkdirFusePath(memory,'/directory');
 await writeFuseFile(memory,'/directory/file',new Uint8Array([1]));
 await linkFusePath(memory,'/directory/file','/directory/alias');
 await symlinkFusePath(memory,'file','/directory/link');
 await symlinkFusePath(memory,'missing','/directory/broken');
 const fs={...memory,lookup:vi.fn(memory.lookup),forget:vi.fn(memory.forget),statChild:vi.fn(async(...args:Parameters<typeof memory.lookup>)=>{
  const entry=await memory.lookup(...args);
  try{return entry.attr;}finally{await memory.forget(entry.ino,1);}
 })};
 const directory=new PythonDirectory(fs,'/directory',{},Infinity);
 await directory.prepare();fs.lookup.mockClear();fs.forget.mockClear();
 const translator=new PythonStatTranslator();
 try{
  const file=translator.translate(await directory.lookup('file'));
  expect(translator.translate(await directory.lookup('alias'))).toEqual(file);
  for(const name of ['file','alias','link','broken']){
   const observed=translator.translate(await directory.lookup(name));
   const retained=await resolveFusePath(memory,'/directory/'+name,{followFinal:false});
   try{expect(observed).toEqual(translator.translate(retained));}finally{await retained.forget();}
   if(name==='link'||name==='broken')expect(observed.ino).not.toBe(file.ino);
  }
  // The cursor still addresses its retained directory after that directory moves.
  await renameFusePath(memory,'/directory','/moved');
  expect(translator.translate(await directory.lookup('file'))).toEqual(file);
  await removeFusePath(memory,'/moved/file');
  await expect(directory.lookup('file')).rejects.toMatchObject({code:'ENOENT'});
  await writeFuseFile(memory,'/moved/file',new Uint8Array([2]));
  expect(translator.translate(await directory.lookup('file')).ino).not.toBe(file.ino);
  expect(translator.translate(await directory.lookup('alias')).ino).toBe(file.ino);
  expect(fs.lookup).not.toHaveBeenCalled();expect(fs.forget).not.toHaveBeenCalled();
 }finally{await directory.close();await memory.destroy();}
});

it.each(['unsupported','no domain','no inode'])('directory metadata falls back to retained identity when %s',async(reason)=>{
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory,'/file',new Uint8Array());
 const entry=await memory.lookup(memory.root,new TextEncoder().encode('file'));
 await memory.forget(entry.ino,1);
 const fs={...memory,lookup:vi.fn(memory.lookup),forget:vi.fn(memory.forget),statChild:vi.fn(async()=>{
  if(reason==='unsupported')throw new FsError('ENOTSUP');
  const attr={...entry.attr};
  if(reason==='no domain')delete attr.identityDomain;else delete attr.ino;
  return attr;
 })};
 const directory=new PythonDirectory(fs,'/',{},Infinity);await directory.prepare();
 fs.lookup.mockClear();fs.forget.mockClear();
 try{
  expect(await directory.lookup('file')).toEqual(entry);
  expect(fs.statChild).toHaveBeenCalledTimes(1);
  expect(fs.lookup).toHaveBeenCalledTimes(1);expect(fs.forget).toHaveBeenCalledTimes(1);
 }finally{await directory.close();await memory.destroy();}
});

it.each(['ENOENT','EACCES','EIO'] as const)('directory metadata preserves %s without retrying lookup',async(code)=>{
 const memory=createMemoryFuseFileSystem();
 const error=new FsError(code);
 const fs={...memory,lookup:vi.fn(memory.lookup),statChild:vi.fn(async()=>{throw error;})};
 const directory=new PythonDirectory(fs,'/',{},Infinity);await directory.prepare();fs.lookup.mockClear();
 try{
  await expect(directory.lookup('file')).rejects.toBe(error);expect(fs.lookup).not.toHaveBeenCalled();
 }finally{await directory.close();await memory.destroy();}
});

it('directory close drains admitted child metadata and cancellation still wins',async()=>{
 const memory=createMemoryFuseFileSystem(),controller=new AbortController();
 await writeFuseFile(memory,'/entry',new Uint8Array());
 const attr=await memory.getattr(memory.root);
 let enter!:()=>void,finish!:()=>void;
 const entered=new Promise<void>(resolve=>{enter=resolve;}),blocked=new Promise<void>(resolve=>{finish=resolve;});
 const fs={...memory,statChild:vi.fn(async()=>{enter();await blocked;return attr;}),releasedir:vi.fn(memory.releasedir)};
 const directory=new PythonDirectory(fs,'/',{signal:controller.signal},Infinity);await directory.prepare();
 fs.releasedir.mockClear();
 const pending=directory.lookup('file');await entered;
 const reason=new Error('cancel metadata');controller.abort(reason);
 const rejected=expect(pending).rejects.toBe(reason),closed=directory.close();
 expect(fs.releasedir).not.toHaveBeenCalled();finish();await rejected;await closed;
 expect(fs.releasedir).toHaveBeenCalledTimes(1);await memory.destroy();
});

it('cancelled child metadata does not start a fallback lookup',async()=>{
 const memory=createMemoryFuseFileSystem(),controller=new AbortController();
 const reason=new Error('cancel fallback');
 const fs={...memory,lookup:vi.fn(memory.lookup),statChild:vi.fn(async()=>{controller.abort(reason);throw new FsError('ENOTSUP');})};
 const directory=new PythonDirectory(fs,'/',{signal:controller.signal},Infinity);await directory.prepare();fs.lookup.mockClear();
 try{await expect(directory.lookup('file')).rejects.toBe(reason);expect(fs.lookup).not.toHaveBeenCalled();}
 finally{await directory.close();await memory.destroy();}
});

for(const name of ['entry','entry-with-more-than-16-bytes'])for(const cursor of [false,true])it(`Python directory names preserve leading U+FEFF; name: ${name}, cursor: ${cursor}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 for(const value of [name,'\uFEFF'+name])await writeFuseFile(fs,'/'+value,new Uint8Array());
 const service=new PythonFileSystem(fs,{cwd:'/'});
 try{
  let entries;
  if(cursor){
   const id=await service.dispatch({op:'directoryOpen',args:['/']});
   entries=[await service.dispatch({op:'directoryNext',args:[id]}),await service.dispatch({op:'directoryNext',args:[id]})];
   expect(await service.dispatch({op:'directoryNext',args:[id]})).toBeNull();
   await service.dispatch({op:'close',args:[id]});
  }else entries=await service.dispatch({op:'readdir',args:['/']});
  expect(entries).toEqual([{name,type:'file'},{name:'\uFEFF'+name,type:'file'}]);
 }finally{await service.close();await fs.destroy();}
});

it('Python directory cursors consume lazily and close the caller iterator on early exit',async()=>{
 const fs=createMemoryFuseFileSystem();let consumed=0,closed=0;
 const core=fs;
 vi.spyOn(core,'readdir').mockImplementation(async (_ino,_dh,offset,maxEntries)=>{
  if(maxEntries===0)return {entries:[],eof:false};
  const index=Number(offset);consumed++;
  return {entries:[{name:new TextEncoder().encode('entry-'+index),type:'file',nextOffset:offset+1n}],eof:false};
 });
 const release=core.releasedir.bind(core);
 vi.spyOn(core,'releasedir').mockImplementation(async(...args)=>{closed++;await release(...args);});
 const service=new PythonFileSystem( fs,{cwd:'/'});
 try{
  const id=await service.dispatch({op:'directoryOpen',args:['/']});
  expect(consumed).toBe(1);
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toEqual({name:'entry-0',type:'file'});
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toEqual({name:'entry-1',type:'file'});
  expect(consumed).toBe(2);
  await service.dispatch({op:'close',args:[id]});expect(closed).toBe(1);
  await expect(service.dispatch({op:'directoryNext',args:[id]})).rejects.toMatchObject({code:'EBADF'});
 }finally{await service.close();}
});

it('Python directory cursors share descriptor admission and enforce the configured entry limit',async()=>{
 const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/a',new Uint8Array());await writeFuseFile(fs, '/b',new Uint8Array());
 const service=new PythonFileSystem( fs,{cwd:'/',maxOpenFiles:1,maxDirectoryEntries:1});
 try{
  const id=await service.dispatch({op:'directoryOpen',args:['/']});
  await expect(service.dispatch({op:'open',args:['/a', 0]})).rejects.toMatchObject({code:'EMFILE'});
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toEqual({name:'a',type:'file'});
  await expect(service.dispatch({op:'directoryNext',args:[id]})).rejects.toMatchObject({code:'EFBIG'});
  await service.dispatch({op:'close',args:[id]});
  const file=await service.dispatch({op:'open',args:['/a', 0]});
  await expect(service.dispatch({op:'directoryOpen',args:['/']})).rejects.toMatchObject({code:'EMFILE'});
  await service.dispatch({op:'close',args:[file]});
 }finally{await service.close();}
});

it('Python directory acquisition errors are eager and disposal retires abandoned cursors',async()=>{
 const fs=createMemoryFuseFileSystem();let closed=0;
 const service=new PythonFileSystem( fs,{cwd:'/'});
 await expect(service.dispatch({op:'directoryOpen',args:['/missing']})).rejects.toMatchObject({code:'ENOENT'});
 await writeFuseFile(fs, '/a',new Uint8Array());
 const release=fs.releasedir.bind(fs);
 vi.spyOn(fs,'releasedir').mockImplementation(async(...args)=>{closed++;await release(...args);});
 await service.dispatch({op:'directoryOpen',args:['/']});await service.close();expect(closed).toBe(1);
});

it('directory lookups reject traversal and close waits for an admitted retained lookup',async()=>{
 const fs=createMemoryFuseFileSystem();
 await writeFuseFile(fs,'/entry',new Uint8Array());
 const service=new PythonFileSystem(fs,{cwd:'/'});
 const id=await service.dispatch({op:'directoryOpen',args:['/']});
 const lookup=fs.lookup.bind(fs);
 const observed=vi.spyOn(fs,'lookup');
 for(const name of ['','.','..','entry/child','entry\0']){
  await expect(service.dispatch({op:'directoryLookup',args:[id,name]})).rejects.toMatchObject({code:'EINVAL'});
 }
 expect(observed).not.toHaveBeenCalled();
 let start!:()=>void,finish!:()=>void;
 const entered=new Promise<void>(resolve=>{start=resolve;}),blocked=new Promise<void>(resolve=>{finish=resolve;});
 observed.mockImplementation(async(...args)=>{
  const entry=await lookup(...args);start();await blocked;return entry;
 });
 const released=vi.spyOn(fs,'releasedir');
 const pending=service.dispatch({op:'directoryLookup',args:[id,'entry']});
 await entered;
 const closed=service.dispatch({op:'close',args:[id]});
 expect(released).not.toHaveBeenCalled();
 finish();await pending;await closed;
 expect(released).toHaveBeenCalledTimes(1);
 await service.close();await fs.destroy();
});

it('Python directory close drains a pending read after cancellation and retires its iterator',async()=>{
 const fs=createMemoryFuseFileSystem(),controller=new AbortController();let pulls=0,closed=0;
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 const core=fs;
 vi.spyOn(core,'readdir').mockImplementation(async (_ino,_dh,offset,maxEntries)=>{
  if(maxEntries===0)return {entries:[],eof:false};
  if(++pulls>1)await blocked;
  return {entries:[{name:new TextEncoder().encode('entry'),type:'file',nextOffset:offset+1n}],eof:false};
 });
 const releaseDirectory=core.releasedir.bind(core);
 vi.spyOn(core,'releasedir').mockImplementation(async(...args)=>{closed++;await releaseDirectory(...args);});
 const service=new PythonFileSystem( fs,{cwd:'/',signal:controller.signal});
 const id=await service.dispatch({op:'directoryOpen',args:['/']});
 await service.dispatch({op:'directoryNext',args:[id]});
 const pending=service.dispatch({op:'directoryNext',args:[id]});
 await Promise.resolve();
 const reason=new Error('cancelled directory read');controller.abort(reason);
 const rejected=expect(pending).rejects.toBe(reason);
 const retired=service.dispatch({op:'close',args:[id]});
 expect(closed).toBe(0);release();await rejected;await retired;await service.close();expect(closed).toBe(1);
});

for(const reason of [false,null,0,'',new Error('cancelled cursor')])for(const route of ['guest','teardown'])it(`Python ${route} closes a parked cancelled cursor: ${String(reason)}`,async()=>{
 const fs=createMemoryFuseFileSystem(),controller=new AbortController();
 await writeFuseFile(fs,'/entry',new Uint8Array());
 const released=vi.spyOn(fs,'releasedir');
 const service=new PythonFileSystem(fs,{cwd:'/',signal:controller.signal});
 const id=await service.dispatch({op:'directoryOpen',args:['/']});
 controller.abort(reason);
 if(route==='guest')await service.dispatch({op:'close',args:[id]});
 await service.close();
 expect(released).toHaveBeenCalledTimes(1);
 await fs.destroy();
});

for(const failure of [false,null,0,new Error('release failed')])it(`Python cursor disposal preserves a cleanup failure: ${String(failure)}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 await writeFuseFile(fs,'/entry',new Uint8Array());
 const release=fs.releasedir;
 vi.spyOn(fs,'releasedir').mockImplementation(async(...args)=>{await release(...args);throw failure;});
 const service=new PythonFileSystem(fs,{cwd:'/'});
 await service.dispatch({op:'directoryOpen',args:['/']});
 await expect(service.close()).rejects.toBe(failure);
 await expect(service.close()).rejects.toBe(failure);
 await fs.destroy();
});
