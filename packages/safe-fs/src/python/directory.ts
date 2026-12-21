import {FsError} from '../contracts/errors.js';
import type {FuseDirectoryEntry,FuseFileSystem,ResolveFusePathOptions} from '../contracts/fuse.js';
import {finishCleanup} from '../contracts/cleanup.js';
import {iterateFuseDirectory,resolveFusePath} from '../fs/fuse-runtime.js';

/** One prefetched entry makes acquisition errors eager without buffering a listing. */
export class PythonDirectory {
 #first:IteratorResult<FuseDirectoryEntry>|undefined;
 #tail:Promise<unknown>=Promise.resolve();
 #closing:Promise<void>|undefined;
 #count=0;
 #iterator:AsyncIterator<FuseDirectoryEntry>|undefined;
 #root:Awaited<ReturnType<typeof resolveFusePath>>|undefined;
 readonly #fs:FuseFileSystem;
 readonly #path:string;
 readonly #options:ResolveFusePathOptions;
 readonly #limit:number;
 constructor(fs:FuseFileSystem,path:string,options:ResolveFusePathOptions,limit:number){
  this.#fs=fs;this.#path=path;this.#options=options;this.#limit=limit;
 }
 async prepare():Promise<void>{
  this.#root=await resolveFusePath(this.#fs,this.#path,this.#options);
  if(this.#root.attr.type!=='directory')throw new FsError('ENOTDIR');
  this.#iterator=iterateFuseDirectory(this.#fs,'/',{...this.#options,root:this.#root.ino,maxEntries:this.#limit});
  this.#first=await this.#iterator.next();
 }
 #run<T>(action:()=>Promise<T>):Promise<T>{
  if(this.#closing)return Promise.reject(new FsError('EBADF'));
  const work=this.#tail.then(async()=>{
   this.#options.signal?.throwIfAborted();
   const value=await action();
   this.#options.signal?.throwIfAborted();
   return value;
  });
  this.#tail=work.catch(()=>{});return work;
 }
 next():Promise<{name:string;type:FuseDirectoryEntry['type']}|null>{
  return this.#run(async()=>{
   const value=this.#first??await this.#iterator!.next();this.#first=undefined;
   if(value.done)return null;
   if(++this.#count>this.#limit)throw new FsError('EFBIG',{syscall:'readdir'});
   return {name:new TextDecoder("utf-8", {fatal:true,ignoreBOM:true}).decode(value.value.name),type:value.value.type};
  });
 }
 stat(){
  return this.#run(async()=>({ino:this.#root!.ino,attr:await this.#fs.getattr(this.#root!.ino,undefined,this.#options)}));
 }
 lookup(name:string){
  return this.#run(async()=>{
   if(!name||name==='.'||name==='..'||name.includes('/')||name.includes('\0'))throw new FsError('EINVAL');
   const bytes=new TextEncoder().encode(name);
   if(this.#fs.statChild){
    try{
     const attr=await this.#fs.statChild(this.#root!.ino,bytes,this.#options);
     // Canonical metadata identifies the child without acquiring a lookup reference.
     if(attr.identityDomain&&attr.ino!==undefined)return {attr};
    }catch(error){if(!(error instanceof FsError)||error.code!=='ENOTSUP')throw error;}
   }
   this.#options.signal?.throwIfAborted();
   const entry=await this.#fs.lookup(this.#root!.ino,bytes,this.#options);
   await this.#fs.forget(entry.ino,1);return entry;
  });
 }
 rewind():Promise<void>{
  return this.#run(async()=>{
   await this.#iterator!.return?.();
   this.#count=0;this.#first=undefined;
   this.#iterator=iterateFuseDirectory(this.#fs,'/',{...this.#options,root:this.#root!.ino,maxEntries:this.#limit});
   this.#first=await this.#iterator.next();
  });
 }
 close():Promise<void>{
  return this.#closing??=this.#tail.then(async()=>{
   this.#first=undefined;
   let failed=false;
   try{await this.#iterator?.return?.();}
   catch(error){
    const signal=this.#options.signal;
    if(!signal?.aborted||!Object.is(error,signal.reason)){failed=true;throw error;}
   }
   finally{await finishCleanup(async()=>{await this.#root?.forget();},failed);}
  });
 }
}
