import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile, resolveFusePath } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (s: string) => new TextEncoder().encode(s);
const mount = (path: string, core: ReturnType<typeof createMemoryFuseFileSystem>, readOnly = false) => ({path, core, readOnly});
async function* source(s: string) { yield bytes(s); }

test("mount routes nested and synthetic directories and borrows backing cores", async () => {
  const root = createMemoryFuseFileSystem(), data = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/dev"); // Match the Rust fixture's enabled device-directory entry.
  await writeFuseFile(root, "/root-file", bytes("root")); await writeFuseFile(root, "/mnt", bytes("shadowed"));
  await writeFuseFile(data, "/file", bytes("mounted")); await writeFuseFile(data, "/nested", bytes("shadowed"));
  await writeFuseFile(nested, "/nested-file", bytes("deep"));
  const fs = createMountFuseFileSystem([mount("/",root),mount("/mnt",data),mount("/mnt/nested",nested),mount("/missing/deep",nested)]);
  for (const [path,value] of [["/root-file","root"],["/mnt/file","mounted"],["/mnt/nested/nested-file","deep"],["/missing/deep/nested-file","deep"]])
    assert.deepEqual(await readFuseFile(fs,path!),bytes(value!));
  const dh = await fs.opendir(fs.root); let offset=0n; const names:string[]=[];
  for (;;) { const page=await fs.readdir(fs.root,dh,offset,1); assert(page.entries.length<=1); for(const e of page.entries){offset=e.nextOffset;names.push(new TextDecoder().decode(e.name));} if(page.eof)break; }
  assert.deepEqual(names.sort(),["dev","missing","mnt","root-file"]);
  await assert.rejects(fs.readdir(fs.root,dh,offset+1n,1),{code:"EINVAL"});
  assert.deepEqual(await fs.readdir(fs.root,dh,0n,0),{entries:[],eof:false});
  await fs.releasedir(fs.root,dh); await fs.destroy();
  await assert.rejects(fs.getattr(fs.root),{code:"EBADF"});
  assert.deepEqual(await readFuseFile(root,"/root-file"),bytes("root")); assert.deepEqual(await readFuseFile(data,"/file"),bytes("mounted"));
  await Promise.all([root.destroy(),data.destroy(),nested.destroy()]);
});

test("mount aliases retain identity and reject handles across separate mounts", async()=>{
  const root=createMemoryFuseFileSystem(),data=createMemoryFuseFileSystem(); await writeFuseFile(data,"/file",bytes("value"));
  const original=await data.lookup(data.root,bytes("file"));const linked=await data.link!(original.ino,data.root,bytes("alias"));await data.forget(original.ino,2);
  const fs=createMountFuseFileSystem([mount("/",root),mount("/a",data),mount("/b",data)]);
  const a=await resolveFusePath(fs,"/a/file"),alias=await resolveFusePath(fs,"/a/alias"),b=await resolveFusePath(fs,"/b/file");
  assert.equal(a.ino,alias.ino);assert.notEqual(a.ino,b.ino);
  const fh=await fs.open(a.ino);await assert.rejects(fs.read(b.ino,fh,0n,1),{code:"EBADF"});await assert.rejects(fs.release(b.ino,fh),{code:"EBADF"});
  await a.forget();await alias.forget();await b.forget();await data.unlink!(data.root,bytes("file"));await data.unlink!(data.root,bytes("alias"));
  assert.deepEqual(await fs.read(a.ino,fh,0n,20),bytes("value"));await fs.release(a.ino,fh);await assert.rejects(fs.getattr(a.ino),{code:"EBADF"});
  await fs.destroy();await root.destroy();await data.destroy();
});

test("mounted directory retains routing after ancestor replacement",async()=>{
 const root=createMemoryFuseFileSystem(),data=createMemoryFuseFileSystem();await mkdirFusePath(data,"/dir");await writeFuseFile(data,"/dir/old",bytes("retained"));
 const fs=createMountFuseFileSystem([mount("/",root),mount("/mnt",data)]),entry=await resolveFusePath(fs,"/mnt/dir"),dh=await fs.opendir(entry.ino);
 await data.rename!(data.root,bytes("dir"),data.root,bytes("moved"));await mkdirFusePath(data,"/dir");await writeFuseFile(data,"/dir/new",bytes("wrong"));await entry.forget();
 assert.deepEqual((await fs.readdir(entry.ino,dh,0n,2)).entries.map(e=>new TextDecoder().decode(e.name)),["old"]);
 const child=await fs.lookup(entry.ino,bytes("old")),fh=await fs.open(child.ino);assert.deepEqual(await fs.read(child.ino,fh,0n,20),bytes("retained"));
 await fs.release(child.ino,fh);await fs.forget(child.ino,1);await fs.releasedir(entry.ino,dh);await assert.rejects(fs.getattr(entry.ino),{code:"EBADF"});
 await fs.destroy();await root.destroy();await data.destroy();
});

test("mounted symlinks stay local and read-only mounts refuse writes",async()=>{
 const root=createMemoryFuseFileSystem(),data=createMemoryFuseFileSystem();await writeFuseFile(root,"/file",bytes("outside"));await writeFuseFile(data,"/file",bytes("inside"));
 for(const [name,target]of [["absolute","/file"],["escape","../file"]]){const e=await data.symlink!(data.root,bytes(name!),bytes(target!));await data.forget(e.ino,1);}
 const fs=createMountFuseFileSystem([mount("/",root),mount("/mnt",data,true)]);assert.deepEqual(await readFuseFile(fs,"/mnt/absolute"),bytes("inside"));await assert.rejects(readFuseFile(fs,"/mnt/escape"),{code:"EACCES"});
 const file=await resolveFusePath(fs,"/mnt/file"),parent=await resolveFusePath(fs,"/mnt");await assert.rejects(fs.open(file.ino,{access:"write",writeOperation:"write"}),{code:"EROFS"});await assert.rejects(fs.create!(parent.ino,bytes("new"),{flag:"wx"}),{code:"EROFS"});
 await file.forget();await parent.forget();await fs.destroy();await root.destroy();await data.destroy();
});

test("mount publication preserves identity and permits producer callbacks",async()=>{
 const core=createMemoryFuseFileSystem();await writeFuseFile(core,"/file",bytes("old"));const fs=createMountFuseFileSystem([mount("/",core)]);
 const file=await fs.lookup(fs.root,bytes("file")),fh=await fs.open(file.ino);let closed=0;
 async function* input(){try{await fs.getattr(fs.root);yield bytes("new");}finally{closed++;}}
 const result=await fs.publish!(fs.root,bytes("file"),input(),{expected:file.attr.revision!,preserveIdentity:true});assert.equal(result.ino,file.ino);assert.deepEqual(await fs.read(file.ino,fh,0n,10),bytes("new"));assert.equal(closed,1);
 await fs.release(file.ino,fh);await fs.forget(file.ino,2);await fs.destroy();await core.destroy();
});

test("nested mount boundaries survive parent retirement and clamp absolute links",async()=>{
 const data=createMemoryFuseFileSystem(),root=createMemoryFuseFileSystem(),outer=createMemoryFuseFileSystem();await writeFuseFile(data,"/file",bytes("inside"));await writeFuseFile(root,"/file",bytes("wrong"));const link=await data.symlink!(data.root,bytes("link"),bytes("/file"));await data.forget(link.ino,1);
 const inner=createMountFuseFileSystem([mount("/",root),mount("/nested",data)]),fs=createMountFuseFileSystem([mount("/",outer),mount("/outer",inner)]);
 assert.deepEqual(await readFuseFile(fs,"/outer/nested/link"),bytes("inside"));const parent=await resolveFusePath(fs,"/outer/nested"),file=await fs.lookup(parent.ino,bytes("file"));assert.equal(file.boundary,parent.ino);
 await parent.forget();await fs.getattr(file.boundary!);await fs.forget(file.ino,1);await assert.rejects(fs.getattr(file.boundary!),{code:"EBADF"});await fs.destroy();await inner.getattr(inner.root);await inner.destroy();await Promise.all([data.destroy(),root.destroy(),outer.destroy()]);
});

test("mount destruction restores pending directory mode and borrows its core",async()=>{
 const core=createMemoryFuseFileSystem(),fs=createMountFuseFileSystem([mount("/",core)]);
 const entry=await fs.mkdir!(fs.root,bytes("dir"),0o700,{restoreMode:0o500});const restore=entry.modeRestore!;
 assert.equal((await fs.getattr(entry.ino)).mode&0o7777,0o700);await fs.forget(entry.ino,1);await fs.destroy();
 const directory=await core.lookup(core.root,bytes("dir"));assert.equal(directory.attr.mode&0o7777,0o500);await core.forget(directory.ino,1);await restore.restore();await core.destroy();
});

test("mount mutations keep retained parents and conditional receipts",async()=>{
 const root=createMemoryFuseFileSystem(),data=createMemoryFuseFileSystem();await mkdirFusePath(data,"/dir");
 const fs=createMountFuseFileSystem([mount("/",root),mount("/mnt",data)]),parent=await resolveFusePath(fs,"/mnt/dir");
 await data.rename!(data.root,bytes("dir"),data.root,bytes("moved"));await mkdirFusePath(data,"/dir");
 const file=await fs.create!(parent.ino,bytes("file"),{flag:"wx",access:"readwrite",writeOperation:"write"});
 assert.equal(await fs.write!(file.ino,file.fh,0n,bytes("old")),3);assert.equal((await fs.append!(file.ino,file.fh,bytes("!"))).position,4n);
 const before=await fs.getattr(file.ino,file.fh),alias=await fs.link!(file.ino,parent.ino,bytes("alias"));assert.equal(alias.ino,file.ino);
 await fs.rename!(parent.ino,bytes("file"),parent.ino,bytes("renamed"));await assert.rejects(fs.unlink!(parent.ino,bytes("renamed"),{expected:before.revision!}),{code:"EAGAIN"});
 await fs.unlink!(parent.ino,bytes("renamed"));await fs.unlink!(parent.ino,bytes("alias"));assert.deepEqual(await fs.read(file.ino,file.fh,0n,10),bytes("old!"));await assert.rejects(readFuseFile(data,"/dir/file"),{code:"ENOENT"});
 await fs.release(file.ino,file.fh);await fs.forget(file.ino,2);await parent.forget();await fs.destroy();await data.getattr(data.root);await data.destroy();await root.destroy();
});

test("mount destruction cancels pending publication and drains its owner",async()=>{
 const core=createMemoryFuseFileSystem();await writeFuseFile(core,"/file",bytes("old"));const fs=createMountFuseFileSystem([mount("/",core)]),file=await fs.lookup(fs.root,bytes("file"));
 let entered!:()=>void,closes=0;const started=new Promise<void>(resolve=>{entered=resolve;});
 const input={ [Symbol.asyncIterator](){return this;},next(){entered();return new Promise<IteratorResult<Uint8Array>>(()=>{});},async return(){closes++;return {done:true as const,value:undefined};} };
 const publishing=fs.publish!(fs.root,bytes("file"),input,{expected:file.attr.revision!});await started;const destroyed=fs.destroy();await assert.rejects(publishing,{code:"EBADF"});await destroyed;
 assert.equal(closes,1);assert.deepEqual(await readFuseFile(core,"/file"),bytes("old"));await core.destroy();
});

test("mount directory cookies replay after checkpoint eviction and check generation",async()=>{
 const core=createMemoryFuseFileSystem(),nested=createMemoryFuseFileSystem();await mkdirFusePath(core,"/dev");for(let i=0;i<160;i++)await writeFuseFile(core,`/f${String(i).padStart(3,"0")}`,bytes(""));
 const fs=createMountFuseFileSystem([mount("/",core),mount("/synthetic/deep",nested)]),dh=await fs.opendir(fs.root);let offset=0n;const names:Uint8Array[]=[];
 for(;;){const page=await fs.readdir(fs.root,dh,offset,1);for(const e of page.entries){offset=e.nextOffset;names.push(e.name);}if(page.eof)break;}
 assert.equal(names.length,162);for(const offset of [1,37,100,0,159])assert.deepEqual((await fs.readdir(fs.root,dh,BigInt(offset),1)).entries[0]!.name,names[offset]);
 await writeFuseFile(core,"/changed",bytes(""));await assert.rejects(fs.readdir(fs.root,dh,0n,0),{code:"EAGAIN"});await fs.releasedir(fs.root,dh);await fs.destroy();await core.destroy();await nested.destroy();
});

test("mount routes and cross-mount mutations refuse without effects",async()=>{
 const root=createMemoryFuseFileSystem(),data=createMemoryFuseFileSystem();
 await writeFuseFile(root,"/file",bytes("root"));await writeFuseFile(data,"/file",bytes("mounted"));
 const link=await root.symlink!(root.root,bytes("into-mount"),bytes("/mnt/file"));await root.forget(link.ino,1);
 const fs=createMountFuseFileSystem([mount("/",root),mount("/mnt",data)]);
 await assert.rejects(readFuseFile(fs,"/into-mount"),{code:"EACCES"});
 const file=await fs.lookup(fs.root,bytes("file")),mounted=await fs.lookup(fs.root,bytes("mnt"));
 await assert.rejects(fs.unlink!(fs.root,bytes("mnt")),{code:"EBUSY"});
 await assert.rejects(fs.rename!(fs.root,bytes("file"),mounted.ino,bytes("renamed")),{code:"EXDEV"});
 await assert.rejects(fs.link!(file.ino,mounted.ino,bytes("linked")),{code:"EXDEV"});
 assert.deepEqual(await readFuseFile(root,"/file"),bytes("root"));assert.deepEqual(await readFuseFile(data,"/file"),bytes("mounted"));
 await assert.rejects(data.lookup(data.root,bytes("renamed")),{code:"ENOENT"});await assert.rejects(data.lookup(data.root,bytes("linked")),{code:"ENOENT"});
 await fs.forget(file.ino,1);await fs.forget(mounted.ino,1);await fs.destroy();await root.destroy();await data.destroy();
});

test("mount cleanup lease retains backing ownership after view destruction",async()=>{
 const core=createMemoryFuseFileSystem(),fs=createMountFuseFileSystem([mount("/",core)]);
 const file=await fs.create!(fs.root,bytes("owned"),{flag:"wx",ownCleanup:true});
 await fs.destroy();const retained=await core.lookup(core.root,bytes("owned"));await core.forget(retained.ino,1);
 await file.cleanup!.remove();await assert.rejects(core.lookup(core.root,bytes("owned")),{code:"ENOENT"});await core.getattr(core.root);await core.destroy();
});

test("concurrent mount destruction waits for restoration and shares failure",async()=>{
 const core=createMemoryFuseFileSystem();let entered!:()=>void,proceed!:()=>void;
 const started=new Promise<void>(r=>{entered=r;}),released=new Promise<void>(r=>{proceed=r;});const failure=new Error("restore failed");
 const backing={...core,async mkdir(...args:Parameters<NonNullable<typeof core.mkdir>>){
   const entry=await core.mkdir!(...args),lease=entry.modeRestore!;
   return {...entry,modeRestore:{async restore(){entered();await released;await lease.restore();throw failure;}}};
 }};
 const fs=createMountFuseFileSystem([mount("/",backing)]);const directory=await fs.mkdir!(fs.root,bytes("dir"),0o700,{restoreMode:0o500});await fs.forget(directory.ino,1);
 const first=fs.destroy();await started;const second=fs.destroy();assert.equal(second,first);
 let finished=false;void second.catch(()=>{}).finally(()=>{finished=true;});await Promise.resolve();assert.equal(finished,false);
 proceed();await assert.rejects(first,e=>e===failure);await assert.rejects(second,e=>e===failure);await core.destroy();
});
