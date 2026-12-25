import { strict as assert } from 'node:assert';
import { test, vi } from 'vitest';
import { mountPythonFileSystem, writePythonStat } from '../../src/python/emscripten.js';

test('Emscripten forwards partial timestamps without reading or replacing omitted fields', () => {
 const FS: Record<string, any> = {root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},
  ErrnoError:class extends Error {constructor(readonly errno:number){super(String(errno));}}};
 for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
 const request=vi.fn((operation:string,path:string)=>operation==='realpath'?path:{type:'file',mode:0o644});
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{EROFS:69},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 const node=FS.mkdir('file');
 node.name='file';node.parent={};node.parent.parent=node.parent;
 for (const times of [[null,1704164646000],[-1001,null],[null,null],[-2000,-1001]]) {
  request.mockClear();
  FS.utime('file',...times);
  assert.deepEqual(request.mock.calls,[['utimes','/work/file',...times]]);
  request.mockClear();
  node.node_ops.setattr(node,{atime:times[0],mtime:times[1]});
  assert.deepEqual(request.mock.calls,[['utimes','/file',...times]]);
 }
 request.mockClear();
 node.node_ops.setattr(node,{mtime:0});
 assert.deepEqual(request.mock.calls,[['utimes','/file',null,0]]);
 request.mockClear();
 assert.throws(()=>FS.utime('/.runtime/file',null,1234),{errno:69});
 assert.equal(request.mock.calls.length,0);
});

test('Emscripten directory streams enumerate retained entries and release duplicate handles', () => {
 const FS:Record<string,any>={root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},createStream:(stream:any)=>stream,
  ErrnoError:class extends Error {constructor(readonly errno:number){super(String(errno));}}};
 for(const method of ['destroyNode','chdir','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 const names=['日本語','removed','file'];
 let index=0;
 const request=vi.fn((operation:string,...args:any[])=>{
  if(operation==='realpath')return '/work';
  if(operation==='directoryOpen')return 7;
  if(operation==='directoryNext')return index<names.length?{name:names[index++]}:null;
  if(operation==='directoryRewind'){index=0;return;}
  if(operation==='directoryLookup'){
   assert.equal(args[0],7);
   if(args[1]==='removed')throw new FS.ErrnoError(44);
   return {ino:args[1]==='file'?456:123,type:args[1]==='file'?'file':'directory'};
  }
  return {type:'directory',mode:0o755};
 });
 const runtimeModule={HEAPU8:new Uint8Array(1024),SYSCALLS:{writeStat(){}}};
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,
  errno:{ENOTSUP:138,EINVAL:28,ENOENT:44,EIO:29,EOVERFLOW:61,ENAMETOOLONG:37},synchronizationFlags:0,runtimeModule});
 request.mockClear();
 const stream=FS.open('dataset',65536|524288);
 assert.deepEqual(request.mock.calls,[['directoryOpen','/work/dataset'],['fstat',7]]);
 const ops=stream.stream_ops;
 assert.throws(()=>ops.getdents(stream,0,279),{errno:28});
 assert.throws(()=>ops.getdents(stream,1000,280),{errno:28});
 assert.equal(index,0,'invalid buffers must not consume entries');
 assert.equal(ops.getdents(stream,0,280),280);
 const view=new DataView(runtimeModule.HEAPU8.buffer);
 assert.equal(view.getBigUint64(0,true),123n);
 assert.equal(view.getBigInt64(8,true),280n);
 assert.equal(view.getUint16(16,true),280);
 assert.equal(runtimeModule.HEAPU8[18],4);
 assert.equal(new TextDecoder().decode(runtimeModule.HEAPU8.subarray(19,28)),'日本語');
 ops.dup(stream);
 const duplicate={...stream};
 ops.close(stream);
 assert.equal(request.mock.calls.some(([op])=>op==='close'),false);
 assert.equal(ops.getdents(duplicate,0,560),280);
 assert.equal(view.getBigUint64(0,true),456n);
 assert.equal(runtimeModule.HEAPU8[18],8);
 assert.equal(ops.getdents(duplicate,0,280),0);
 assert.throws(()=>ops.llseek(duplicate,1,0),{errno:138});
 assert.equal(ops.llseek(duplicate,0,0),0);
 assert.equal(ops.getdents(duplicate,0,560),560);
 request.mockImplementationOnce(()=>{throw new FS.ErrnoError(138);});
 assert.throws(()=>ops.getdents(duplicate,0,280),{errno:138},'unsupported enumeration must not look empty');
 ops.close(duplicate);
 assert.deepEqual(request.mock.calls.filter(([op])=>op==='close'),[['close',7]]);
 request.mockClear();
 assert.throws(()=>FS.open('dataset',65536|1),{errno:138});
 assert.deepEqual(request.mock.calls,[]);
 FS.createStream=()=>{throw new Error('descriptor limit');};
 assert.throws(()=>FS.open('dataset',65536),/descriptor limit/);
 assert.deepEqual(request.mock.calls,[['directoryOpen','/work/dataset'],['fstat',7],['close',7]]);
});

test('Python mount preserves leading U+FEFF through the runtime syscall string decoder', () => {
 const FS:Record<string,any>={root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},createStream:(stream:any)=>stream};
 for(const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 const request=vi.fn((operation:string,path:string)=>operation==='realpath'?path:operation==='open'?1:operation==='fileInfo'?{seekable:true}:{type:'file',mode:0o644});
 const runtimeModule={HEAPU8:new Uint8Array(512),SYSCALLS:{writeStat(){},getStr(pointer:number):string{
  assert.equal(this,runtimeModule.SYSCALLS);
  const bytes=runtimeModule.HEAPU8.subarray(pointer,runtimeModule.HEAPU8.indexOf(0,pointer));
  // The pinned runtime switches from its byte loop to TextDecoder above 16 bytes.
  return new TextDecoder('utf-8',{ignoreBOM:bytes.length<=16}).decode(bytes);
 }}};
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule});
 for(const name of ['plain','\uFEFFentry','\uFEFF'+'x'.repeat(13),'\uFEFF'+'x'.repeat(14),'\uFEFFentry-with-more-than-16-bytes','\uFEFF\uFEFFentry-with-more-than-16-bytes']){
  // Emscripten refreshes HEAPU8 when Wasm grows its memory.
  runtimeModule.HEAPU8=new Uint8Array(512);
  runtimeModule.HEAPU8.set(new TextEncoder().encode(name+'\0'),128);
  request.mockClear();
  const stream=FS.open(runtimeModule.SYSCALLS.getStr(128),0);
  assert.deepEqual(request.mock.calls[0],['open','/work/'+name,0,0o666]);
  stream.stream_ops.close(stream);
 }
});

test('Python mount looks up live nodes once without retaining them in the runtime name cache', () => {
 const names=new Set<any>();
 const FS:Record<string,any>={root:{},cwd:()=>'/work',
  createNode(parent:any,name:string,mode:number){const value:any={parent,name,mode};value.parent??=value;names.add(value);return value;},
  destroyNode(value:any){names.delete(value);},
  lookupNode(parent:any,name:string){return [...names].find(value=>value.parent===parent&&value.name===name)??parent.node_ops.lookup(parent,name);},
  mount(type:any,_options:any,path:string){const root=type.mount();if(path==='/')FS.root=root;else FS.lookupNode(FS.root,path.slice(1)).mounted={root};},
  createStream:(stream:any)=>stream};
 for(const method of ['chdir','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 let mode=0o644,missing=false;
 const request=vi.fn((operation:string,path:string)=>{
  if(operation==='realpath')return path;
  if(operation==='open')return 1;
  if(operation==='fileInfo')return {seekable:true};
  if(operation==='read')return Uint8Array.of(7);
  if((operation==='lstat'||operation==='stat')&&missing)throw new Error('removed');
  return {type:path==='/'?'directory':'file',mode};
 });
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 request.mockClear();
 for(let index=0;index<8;index++){
  mode=0o600+index;
  assert.equal(FS.lookupNode(FS.root,'live').mode&0o777,mode);
 }
 assert.deepEqual([request.mock.calls.length,names.size],[8,0]);
 missing=true;
 assert.throws(()=>FS.lookupNode(FS.root,'live'),/removed/);
 missing=false;
 // Retained streams own their nodes; the global path cache must not own them.
 for(let index=0;index<8;index++){
  const stream=FS.open('/live',0);
  missing=true;
  assert.equal(stream.stream_ops.getattr(stream).mode&0o777,mode);
  const bytes=new Uint8Array(1);
  assert.equal(stream.stream_ops.read(stream,bytes,0,1,0),1);
  assert.equal(bytes[0],7);
  stream.stream_ops.close(stream);
  missing=false;
 }
 assert.equal(names.size,0);
 request.mockClear();
 const runtime=FS.lookupNode(FS.root,'.runtime');
 assert.ok(runtime.mounted);
 assert.equal(FS.lookupNode(FS.root,'.runtime'),runtime);
 assert.equal(request.mock.calls.length,0);
});

test('Python mount reconstructs deep node paths with bounded parent traversal', () => {
 const FS: Record<string, any> = {root:{},cwd:()=>'/work',
  createNode:(parent:any,name:string,mode:number)=>({parent,name,mode}),mount(){}};
 for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
 const request=vi.fn((operation:string,path:string)=>operation==='realpath'?path:{type:'directory',mode:0o755});
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 const root:any={name:'/'};
 root.parent=root;
 let parent=root,reads=0;
 const names=Array.from({length:64},(_,index)=>'directory-'+index);
 for(const name of names){
  const ancestor=parent;
  parent={name,get parent(){assert.ok(++reads<=256,'parent chain traversed repeatedly');return ancestor;}};
 }
 const leaf=FS.mkdir('/placeholder');
 leaf.name='résumé.txt';leaf.parent=parent;
 request.mockClear();
 leaf.node_ops.getattr(leaf);
 assert.deepEqual(request.mock.calls,[['lstat','/'+[...names,'résumé.txt'].join('/')]]);
 // Reconstruct from the current nodes after a rename, without cached paths.
 reads=0;parent.name='renamed';
 leaf.node_ops.getattr(leaf);
 assert.equal(request.mock.calls[1]![1],'/'+[...names.slice(0,-1),'renamed','résumé.txt'].join('/'));
});

test('Node Python open forwards O_NOFOLLOW to the authoritative filesystem', () => {
 const FS: Record<string, any> = {root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},createStream:(stream:any)=>stream,
  ErrnoError:class extends Error {constructor(readonly errno:number){super(String(errno));}}};
 for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
 const request=vi.fn((operation:string,path?:string|number) => {
  if (operation==='realpath') return '/work';
  if (operation==='open') {
   if (path==='/work/link') throw new FS.ErrnoError(32);
   return 7;
  }
  if (operation==='fileInfo') return {seekable:true};
  return {type:'file',mode:0o644};
 });
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,
  errno:{ENOTSUP:138},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 request.mockClear();
 assert.equal(FS.open('file',131072).handle,7);
 assert.deepEqual(request.mock.calls,[['open','/work/file',131072,0o666],['fileInfo',7],['fstat',7]]);
 request.mockClear();
 assert.throws(()=>FS.open('link',131072|64|512|2),{errno:32});
 assert.deepEqual(request.mock.calls,[['open','/work/link',131072|64|512|2,0o666]]);
});

test('Python file open reports EISDIR and releases the acquired directory handle', () => {
 const FS: Record<string, any> = {root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},
  ErrnoError:class extends Error {constructor(readonly errno:number){super(String(errno));}}};
 for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
 const request=vi.fn((operation:string) => {
  if (operation==='realpath') return '/work';
  if (operation==='open') return 7;
  if (operation==='fileInfo') return {seekable:false,appendPosition:false};
  return {type:'directory',mode:0o755};
 });
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,
  errno:{EISDIR:31,ENOTSUP:138},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 request.mockClear();
 assert.throws(()=>FS.open('/work',0),{errno:31});
 assert.deepEqual(request.mock.calls,[['open','/work',0,0o666],['fileInfo',7],['fstat',7],['close',7]]);
});

for (const failure of ['fileInfo', 'fstat', 'createStream', undefined]) {
 for (const closeFails of [false, true]) {
  test(`Python open preserves ${failure ?? 'successful acquisition'} when close ${closeFails ? 'fails' : 'succeeds'}`, () => {
   const primary = Object.assign(new Error('open failed'), {errno:2});
   const cleanup = Object.assign(new Error('close failed'), {errno:29});
   const FS: Record<string, any> = {root:{},cwd:()=>'/work',createNode:()=>({}),mount(){},
    createStream(stream:any) { if (failure === 'createStream') throw primary; return stream; }};
   for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
   const request = vi.fn((operation:string) => {
    if (operation === failure) throw primary;
    if (operation === 'close' && closeFails) throw cleanup;
    if (operation === 'realpath') return '/work';
    if (operation === 'open') return 7;
    if (operation === 'fileInfo') return {seekable:true};
    return {type:'file',mode:0o644};
   });
   mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,
    errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
   request.mockClear();
   if (failure) {
    assert.throws(() => FS.open('/work/file',0), error => error === primary);
   } else {
    const stream = FS.open('/work/file',0);
    assert.equal(stream.handle,7);
    assert.equal(request.mock.calls.some(([operation]) => operation === 'close'),false);
    if (closeFails) assert.throws(() => stream.stream_ops.close(stream), error => error === cleanup);
    else stream.stream_ops.close(stream);
   }
   assert.deepEqual(request.mock.calls,[
    ['open','/work/file',0,0o666],['fileInfo',7],
    ...(failure === 'fileInfo' ? [] : [['fstat',7]]),['close',7],
   ]);
  });
 }
}

test('Node Python mappings fill short reads and flush bounded shared writes', () => {
 const bytes=new Uint8Array(65536);
 const content=Uint8Array.of(1,2,3,4);
 const writes:number[][]=[];
 const FS:Record<string,any>={root:{},cwd:()=>'/work',createNode:(_parent:any,_name:string,mode:number)=>({mode}),mount:()=>{},isFile:()=>true,isDir:()=>false,createStream:(stream:any)=>stream};
 for(const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 const request=(op:string,...args:any[])=>{
  if(op==='realpath')return '/work';
  if(op==='open')return 1;
  if(op==='fileInfo')return {seekable:true};
  if(op==='read')return content.slice(args[2],args[2]+Math.min(1,args[1]));
  if(op==='write'){writes.push([...args[1]]);content.set(args[1].subarray(0,1),args[2]);return 1;}
  return {type:'file',mode:0o644,size:4};
 };
 const runtimeModule={HEAPU8:bytes,SYSCALLS:{writeStat(){}},mmapAlloc(length:number){bytes.fill(0,4096,4096+length);return 4096;},_free(){assert.fail('successful mapping was freed early');}};
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:2,errno:{},synchronizationFlags:0,runtimeModule});
 const stream=FS.open('/work/input',2);
 assert.deepEqual(stream.stream_ops.mmap(stream,5,1,3,1),{ptr:4096,allocated:true});
 assert.deepEqual([...bytes.slice(4096,4101)],[2,3,4,0,0]);
 bytes.set([8,9],4096);
 assert.equal(stream.stream_ops.msync(stream,bytes.subarray(4096,4098),1,2,2),0);
 assert.deepEqual(writes,[]);
 assert.equal(stream.stream_ops.msync(stream,bytes.subarray(4096,4098),1,2,1),0);
 assert.deepEqual(writes,[[8,9],[9]]);
 assert.deepEqual([...content],[1,8,9,4]);
});

test('Node Python filesystem preserves supplied character-device numbers', () => {
 const FS:Record<string,any>={root:{},cwd:()=>'/work',createNode:()=>({}),mount:()=>{}};
 for(const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 const request=(op:string,path:string)=>op==='realpath'?path:{type:'character',dev:1,ino:3,mode:0o666,nlink:1,uid:0,gid:0,rdev:265,size:0,atimeMs:0,mtimeMs:0,ctimeMs:0};
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 const bytes=new Uint8Array(128);
 const stat=FS.stat('/dev/urandom');
 assert.equal(stat.rdev,265);
 writePythonStat(bytes,0,stat);
 assert.equal(new DataView(bytes.buffer).getUint32(20,true),265);
});

test('initial Python cwd uses authoritative symlink resolution before runtime normalization', () => {
 const chdir = vi.fn();
 const FS: Record<string, any> = {root:{}, chdir, createNode: () => ({}), mount: () => {}};
 for (const method of ['destroyNode','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method] = () => {};
 const request = vi.fn((operation: string, path: string) => {
  if (operation === 'realpath') {
   assert.equal(path, '/work/link/..');
   return '/deep';
  }
  return {type:'directory',mode:0o755};
 });
 mountPythonFileSystem(FS, {request,cwd:'/work/link/..',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat:()=>{}}}});
 assert.deepEqual(chdir.mock.calls, [['/deep']]);
});

test('installed metadata can read parent-relative runtime files without leaving the runtime mount', () => {
 const stat = vi.fn(() => ({dev:1,ino:2,size:17}));
 const open = vi.fn(() => ({fd:3}));
 const FS: Record<string, any> = {root:{},cwd:()=>'/work',chdir(){},createNode:()=>({}),mount(){},
  ErrnoError:class extends Error {constructor(readonly errno:number){super(String(errno));}}};
 for (const method of ['destroyNode','lookupNode','stat','lstat','fstat','open','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method]=()=>{};
 FS.stat=stat;FS.open=open;
 const request=vi.fn((operation:string,path:string)=>operation==='realpath'?path:{type:'directory',mode:0o755});
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{ENOTSUP:138,EROFS:69},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat(){}}}});
 request.mockClear();
 const path='/.runtime/lib/python3.14/site-packages/../../../bin/pyftsubset';
 assert.equal(FS.stat(path).size,17);
 assert.equal(FS.open(path,0).fd,3);
 assert.deepEqual(stat.mock.calls,[[path]]);
 assert.deepEqual(open.mock.calls,[[path,0,438]]);
 assert.equal(request.mock.calls.length,0);
 for(const escaped of ['/.runtime/../work/data','/.runtime/lib/../../work/data']){
  assert.throws(()=>FS.stat(escaped),{errno:138});
  assert.throws(()=>FS.open(escaped,0),{errno:138});
 }
 assert.throws(()=>FS.open(path,1),{errno:69});
});

test('Python stat ABI preserves block size and pre-epoch millisecond timestamps', () => {
 const bytes = new Uint8Array(128);
 writePythonStat(bytes, 0, {dev:1,ino:2,mode:33188,nlink:1,uid:0,gid:0,rdev:0,size:4,blksize:8192,blocks:1,atime:new Date(-1001),mtime:new Date(1234),ctime:new Date(0)});
 const view = new DataView(bytes.buffer);
 assert.equal(view.getInt32(32,true),8192);
 assert.equal(view.getBigInt64(40,true),-2n);
 assert.equal(view.getUint32(48,true),999000000);
 assert.equal(view.getUint32(64,true),234000000);
});
test('Python stat ABI rejects unknown or overflowing metadata', () => {
 const stat={dev:1,ino:2,mode:33188,nlink:1,uid:0,gid:0,rdev:0,size:4,blksize:8192,blocks:1,atime:new Date(0),mtime:new Date(0),ctime:new Date(0)};
 assert.throws(()=>writePythonStat(new Uint8Array(128),0,{...stat,ino:undefined}), /EOVERFLOW/);
 assert.throws(()=>writePythonStat(new Uint8Array(128),0,{...stat,dev:2**32}), /EOVERFLOW/);
});

test('Python stat ABI preserves canonical fractional milliseconds', () => {
 const bytes = new Uint8Array(128);
 writePythonStat(bytes, 0, {dev:1,ino:2,mode:33188,nlink:1,uid:0,gid:0,rdev:0,size:4,blksize:8192,blocks:1,atimeMs:-0.25,mtimeMs:1250.125,ctimeMs:0});
 const view=new DataView(bytes.buffer);
 assert.equal(view.getBigInt64(40,true),-1n);
 assert.equal(view.getUint32(48,true),999750000);
 assert.equal(view.getBigInt64(56,true),1n);
 assert.equal(view.getUint32(64,true),250125000);
});

test('runtime devices stay disjoint from application identities and retain device distinctions', async () => {
 const { createPythonRuntimeStatMapper } = await import('../../src/python/emscripten.js');
 const map = createPythonRuntimeStatMapper(2);
 const first = map({dev:1,ino:1});
 assert.equal(first.dev,0x80000000);
 assert.equal(first.ino,1);
 assert.equal(map({dev:1,ino:2}).dev,first.dev);
 assert.notEqual(map({dev:2,ino:1}).dev,first.dev);
 assert.equal(map(first),first);
 assert.throws(()=>map({dev:3,ino:1}),/EOVERFLOW/);
});

 test('Python creations apply the current guest mask without masking chmod', () => {
  let mask = 0o22;
  const FS: Record<string, any> = {root:{}, cwd:()=>'/work', createNode:()=>({}), mount:()=>{}, isFile:()=>true, isDir:()=>false, createStream:(stream:any)=>stream};
  for (const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write']) FS[method] = () => {};
  const request = vi.fn((op:string) => op === 'open' ? 1 : op === 'realpath' ? '/work' : op === 'fileInfo' ? {seekable:true} : {type:'file',mode:0o600});
  mountPythonFileSystem(FS, {request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:65536,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat:()=>{}}}, getUmask:()=>mask});
  FS.open('file', 577);
  FS.mkdir('directory');
  mask = 0o77;
  FS.open('private', 193, 0o640);
  FS.mkdir('private-dir',0o750);
  FS.mknod('node',0o100666,0);
  FS.chmod('private',0o666);
  assert.deepEqual(request.mock.calls.filter(([op])=>op==='open'||op==='mkdir'||op==='chmod'), [
   ['open','/work/file',577,0o644],
   ['mkdir','/work/directory',{mode:0o755,exactMode:true}],
   ['open','/work/private',193,0o600],
   ['mkdir','/work/private-dir',{mode:0o700,exactMode:true}],
   ['open','/work/node',193,0o600],
   ['chmod','/work/private',0o666],
  ]);
 });

test.each([undefined, Infinity, 2048])('runtime mapper supports more than 1024 devices with limit %s', async limit => {
 const { createPythonRuntimeStatMapper } = await import('../../src/python/emscripten.js');
 const map = createPythonRuntimeStatMapper(limit);
 for (let dev = 0; dev < 1025; dev++) {
  const stat = map({dev, ino:1});
  assert.equal(stat.dev, 0x80000000 + dev);
  assert.equal(map({dev, ino:2}).dev, stat.dev);
  assert.equal(map(stat), stat);
 }
});

test.each([0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])('runtime mapper rejects invalid device limit %s', async limit => {
 const { createPythonRuntimeStatMapper } = await import('../../src/python/emscripten.js');
 assert.throws(() => createPythonRuntimeStatMapper(limit), RangeError);
});


test('native stat uses an unknown sentinel for absent optional storage geometry', () => {
 const bytes = new Uint8Array(128);
 const stat = {dev:1,ino:2,mode:33188,nlink:1,uid:0,gid:0,rdev:0,size:4,atimeMs:0,mtimeMs:0,ctimeMs:0};
 writePythonStat(bytes, 0, stat);
 const view = new DataView(bytes.buffer);
 assert.equal(view.getInt32(32,true),-1);
 assert.equal(view.getInt32(36,true),-1);
 for (const key of ['blocks','blksize']) for (const value of [-1,NaN,1.5,2**31]) {
  assert.throws(()=>writePythonStat(bytes,0,{...stat,[key]:value}),/EOVERFLOW/);
 }
});

for (const scenario of ['fragmented','short','nonseekable'] as const) test(`Python JS filesystem reads ${scenario} host transfers without truncating guest buffers`,()=>{
 const seekable=scenario!=='nonseekable';
 const FS:Record<string,any>={root:{},cwd:()=>'/work',createNode:()=>({}),mount:()=>{},isFile:()=>true,isDir:()=>false,createStream:(stream:any)=>stream};
 for(const method of ['destroyNode','chdir','lookupNode','open','stat','lstat','fstat','unlink','rmdir','chmod','truncate','utime','mkdir','rename','symlink','readdir','readlink','mknod','write'])FS[method]=()=>{};
 const reads:unknown[][]=[];
 const request=(op:string,...args:any[])=>{
  if(op==='open')return 1;
  if(op==='realpath')return '/work';
  if(op==='fileInfo')return {seekable};
  if(op==='read'){
   reads.push(args);
   const [,length,position]=args;
   return Array.from({length:scenario==='short'?1:length},(_,index)=>(position??10)+index);
  }
  return {type:'file',mode:0o600};
 };
 mountPythonFileSystem(FS,{request,cwd:'/work',runtimeMount:'/.runtime',maxTransferBytes:2,errno:{},synchronizationFlags:0,runtimeModule:{SYSCALLS:{writeStat:()=>{}}}});
 const stream=FS.open('/file',0),buffer=new Uint8Array(9).fill(99);
 const length=stream.stream_ops.read(stream,buffer,2,5,10);
 const expected=scenario==='fragmented'?5:scenario==='short'?1:2;
 assert.equal(length,expected);
 assert.deepEqual([...buffer],[99,99,...Array.from({length:expected},(_,index)=>10+index),...Array(7-expected).fill(99)]);
 assert.deepEqual(reads,scenario==='fragmented'?[[1,2,10],[1,2,12],[1,1,14]]:[[1,2,seekable?10:null]]);
});
