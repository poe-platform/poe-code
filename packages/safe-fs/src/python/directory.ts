import {FsError} from '../contracts/errors.js';
import type {FsOptions} from '../contracts/filesystem.js';
import type {FuseDirectoryEntry,FuseFileSystem} from '../contracts/fuse.js';
import {iterateFuseDirectory} from '../fs/fuse-runtime.js';

/** One prefetched entry makes acquisition errors eager without buffering a listing. */
export class PythonDirectory {
 #first:IteratorResult<FuseDirectoryEntry>|undefined;
 #tail:Promise<unknown>=Promise.resolve();
 #closing:Promise<void>|undefined;
 #count=0;
 readonly #iterator:AsyncIterator<FuseDirectoryEntry>;
 readonly #options:FsOptions;
 readonly #limit:number;
 constructor(fs:FuseFileSystem,path:string,options:FsOptions,limit:number){
  this.#options=options;this.#limit=limit;
  const source=iterateFuseDirectory(fs,path,{...options,maxEntries:limit});
  this.#iterator=source[Symbol.asyncIterator]();
 }
 async prepare():Promise<void>{this.#first=await this.#iterator.next();}
 next():Promise<string|null>{
  if(this.#closing)return Promise.reject(new FsError('EBADF'));
  const work=this.#tail.then(async()=>{
   this.#options.signal?.throwIfAborted();
   const value=this.#first??await this.#iterator.next();this.#first=undefined;
   this.#options.signal?.throwIfAborted();
   if(value.done)return null;
   if(++this.#count>this.#limit)throw new FsError('EFBIG',{syscall:'readdir'});
   return new TextDecoder("utf-8", {fatal:true}).decode(value.value.name);
  });
  this.#tail=work.catch(()=>{});return work;
 }
 close():Promise<void>{
  return this.#closing??=this.#tail.then(async()=>{
   this.#first=undefined;
   try{await this.#iterator.return?.();}
   catch(error){
    const signal=this.#options.signal;
    if(!signal?.aborted||!Object.is(error,signal.reason))throw error;
   }
  });
 }
}
