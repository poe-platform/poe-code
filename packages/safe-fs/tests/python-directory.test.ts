import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import {expect,it,vi} from 'vitest';
import {MemoryFileSystem} from '../src/fs/memory/index.js';
import {PythonFileSystem} from '../src/python/index.js';

it('Python directory cursors consume lazily and close the caller iterator on early exit',async()=>{
 const fs=new MemoryFileSystem();let consumed=0,closed=0;
 const core=fs.fuse!;
 vi.spyOn(core,'readdir').mockImplementation(async (_ino,_dh,offset,maxEntries)=>{
  if(maxEntries===0)return {entries:[],eof:false};
  const index=Number(offset);consumed++;
  return {entries:[{name:new TextEncoder().encode('entry-'+index),type:'file',nextOffset:offset+1n}],eof:false};
 });
 const release=core.releasedir.bind(core);
 vi.spyOn(core,'releasedir').mockImplementation(async(...args)=>{closed++;await release(...args);});
 const service=new PythonFileSystem( fs.fuse!,{cwd:'/'});
 try{
  const id=await service.dispatch({op:'directoryOpen',args:['/']});
  expect(consumed).toBe(1);
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toBe('entry-0');
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toBe('entry-1');
  expect(consumed).toBe(2);
  await service.dispatch({op:'close',args:[id]});expect(closed).toBe(1);
  await expect(service.dispatch({op:'directoryNext',args:[id]})).rejects.toMatchObject({code:'EBADF'});
 }finally{await service.close();}
});

it('Python directory cursors share descriptor admission and enforce the configured entry limit',async()=>{
 const fs=new MemoryFileSystem();await fs.writeFile('/a',new Uint8Array());await fs.writeFile('/b',new Uint8Array());
 const service=new PythonFileSystem( fs.fuse!,{cwd:'/',maxOpenFiles:1,maxDirectoryEntries:1});
 try{
  const id=await service.dispatch({op:'directoryOpen',args:['/']});
  await expect(service.dispatch({op:'open',args:['/a', 0]})).rejects.toMatchObject({code:'EMFILE'});
  expect(await service.dispatch({op:'directoryNext',args:[id]})).toBe('a');
  await expect(service.dispatch({op:'directoryNext',args:[id]})).rejects.toMatchObject({code:'EFBIG'});
  await service.dispatch({op:'close',args:[id]});
  const file=await service.dispatch({op:'open',args:['/a', 0]});
  await expect(service.dispatch({op:'directoryOpen',args:['/']})).rejects.toMatchObject({code:'EMFILE'});
  await service.dispatch({op:'close',args:[file]});
 }finally{await service.close();}
});

it('Python directory acquisition errors are eager and disposal retires abandoned cursors',async()=>{
 const fs=new MemoryFileSystem();let closed=0;
 const service=new PythonFileSystem( fs.fuse!,{cwd:'/'});
 await expect(service.dispatch({op:'directoryOpen',args:['/missing']})).rejects.toMatchObject({code:'ENOENT'});
 await fs.writeFile('/a',new Uint8Array());
 const release=fs.fuse!.releasedir.bind(fs.fuse!);
 vi.spyOn(fs.fuse!,'releasedir').mockImplementation(async(...args)=>{closed++;await release(...args);});
 await service.dispatch({op:'directoryOpen',args:['/']});await service.close();expect(closed).toBe(1);
});

it('Python directory close drains a pending read after cancellation and retires its iterator',async()=>{
 const fs=new MemoryFileSystem(),controller=new AbortController();let pulls=0,closed=0;
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 const core=fs.fuse!;
 vi.spyOn(core,'readdir').mockImplementation(async (_ino,_dh,offset,maxEntries)=>{
  if(maxEntries===0)return {entries:[],eof:false};
  if(++pulls>1)await blocked;
  return {entries:[{name:new TextEncoder().encode('entry'),type:'file',nextOffset:offset+1n}],eof:false};
 });
 const releaseDirectory=core.releasedir.bind(core);
 vi.spyOn(core,'releasedir').mockImplementation(async(...args)=>{closed++;await releaseDirectory(...args);});
 const service=new PythonFileSystem( fs.fuse!,{cwd:'/',signal:controller.signal});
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
 const fs=new MemoryFileSystem().fuse!,controller=new AbortController();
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
 const fs=new MemoryFileSystem().fuse!;
 await writeFuseFile(fs,'/entry',new Uint8Array());
 const release=fs.releasedir;
 vi.spyOn(fs,'releasedir').mockImplementation(async(...args)=>{await release(...args);throw failure;});
 const service=new PythonFileSystem(fs,{cwd:'/'});
 await service.dispatch({op:'directoryOpen',args:['/']});
 await expect(service.close()).rejects.toBe(failure);
 await expect(service.close()).rejects.toBe(failure);
 await fs.destroy();
});
