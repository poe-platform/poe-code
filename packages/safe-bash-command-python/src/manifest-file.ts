import {readBackedPythonManifest} from './manifest-backed.js';
import {jsonValues} from 'safe-bash-query-engine/input';
import {Budget,resolveJqLimits} from 'safe-bash-query-engine/limits';
import {resolveFusePath,mkdirFusePath,resolveFuseParent,type FuseStat,type FuseFileSystem} from '@poe-code/safe-fs/runtime-core';
import {FsError} from 'safe-bash-contracts';
import {resolvePath} from 'safe-bash-contracts/path';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {sha256} from 'safe-bash-checksum-engine/sha256';
import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';
import {openPythonPackageFile} from './package-file.js';
import {createPythonPackageStreamingManifestStore} from './manifest.js';

/** Persistent caller-owned manifests with native conditional publication.
 * filename selects a single existing manifest file; omit it for scope-keyed files.
 * Publication and structured decoding stream; compatibility get returns owned bytes. */
export function createPythonPackageFileManifestStore({fs,directory,maxCacheBytes=Infinity,filename}:{readonly fs:FuseFileSystem;readonly directory:string;readonly maxCacheBytes?:number;readonly filename?:string}){
 if(maxCacheBytes!==Infinity&&(!Number.isSafeInteger(maxCacheBytes)||maxCacheBytes<1))throw new RangeError('Python manifest maxCacheBytes must be positive');
 const root=resolvePath('/',directory);
 const observations=new Map<string,{revision:string;stat:FuseStat}>();
 const path=(scope:string)=>{
  if(typeof scope!=='string'||!scope)throw new TypeError('Invalid Python manifest scope');
  return resolvePath(root,filename??(bytesToHex(sha256(new TextEncoder().encode(scope)))+'.json'));
 };
 async function read<T>(scope:string,{signal,maxBytes=Infinity}:{signal:AbortSignal;maxBytes?:number},consume:(file:NonNullable<Awaited<ReturnType<typeof openPythonPackageFile>>>)=>Promise<T>){
  signal.throwIfAborted();
  let entry:Awaited<ReturnType<typeof resolveFusePath>>;
  try{entry=await resolveFusePath(fs,path(scope),{signal,followFinal:false});}
  catch(error){signal.throwIfAborted();if(error instanceof FsError&&error.code==='ENOENT'){observations.delete(scope);return undefined;}throw error;}
  try{
   const stat=entry.attr;
   if(maxBytes!==Infinity&&stat.size>BigInt(maxBytes))throw new Error('Python package manifest exceeds maxManifestBytes');
   const file=await openPythonPackageFile({fs,signal,cwd:root},path(scope),Infinity,stat);
   if(!file)throw new Error('Python manifests require retained caller reads');
   try{
    const value=await consume(file);
    signal.throwIfAborted();
    let observed=observations.get(scope);
    if(observed&&(observed.stat.revision===undefined)!==(stat.revision===undefined))observed=undefined;
    else if(observed?.stat.revision!==undefined){
     try{await fs.getattr(entry.ino,undefined,{signal,expected:observed.stat.revision});}
     catch(error){signal.throwIfAborted();if(error instanceof FsError&&error.code==='EAGAIN')observed=undefined;else throw error;}
    }
    observed??={revision:crypto.randomUUID(),stat};
    observations.set(scope,observed);
    return {revision:observed.revision,value};
   }finally{await file.close();}
  }finally{await entry.forget();}
 }
 async function* chunks(file:NonNullable<Awaited<ReturnType<typeof openPythonPackageFile>>>){
  for(let offset=0;offset<file.size;){const bytes=await file.read(offset,Math.min(65536,file.size-offset));offset+=bytes.length;yield bytes;}
 }
 const store=createPythonPackageStreamingManifestStore({
  async get(scope,options){
   const result=await read(scope,options,async file=>{
    const bytes=new Uint8Array(file.size);
    let offset=0;for await(const chunk of chunks(file)){bytes.set(chunk,offset);offset+=chunk.length;}
    return bytes;
   });
   return result&&{revision:result.revision,bytes:result.value};
  },
  async compareAndSet(scope,expected,source,{signal}){
   signal.throwIfAborted();
   const filename=path(scope),observed=observations.get(scope),settings={signal};
   if(observed?.revision!==expected)return false;
   await mkdirFusePath(fs,root,{recursive:true,signal});
   if(!fs.publish)throw new Error('Python manifests require atomic publication');
   const destination=await resolveFuseParent(fs,filename,settings);
   const bytes=(async function*(){let count=0;for await(const chunk of source){
    count+=chunk.length;if(count>maxCacheBytes)throw new RangeError('Python package manifest exceeds maxCacheBytes');
    for(let offset=0;offset<chunk.length;offset+=65536){yield chunk.subarray(offset,offset+65536);await yieldTurn(signal);}
   }})();
   try{
    if(observed&&!observed.stat.revision)throw new Error('Python manifests require conditional revision receipts');
    try{
     const entry=await fs.publish(destination.ino,destination.name,bytes,{expected:observed?.stat.revision??null,ancestors:destination.ancestors,mode:0o600,signal});
     await fs.forget(entry.ino,1);
    }catch(error){signal.throwIfAborted();if(error instanceof FsError&&['EAGAIN','EEXIST'].includes(error.code))return false;throw error;}
    if(observations.get(scope)===observed)observations.delete(scope);
    return true;
   }finally{try{await bytes.return(undefined);}finally{await destination.forget();}}
  },
 });
 return {...store,async openSnapshot(scope:string,options:{signal:AbortSignal;maxBytes:number}){
  let snapshot:Awaited<ReturnType<typeof readBackedPythonManifest>>|undefined;
  try{
   const result=await read(scope,options,async file=>snapshot=await readBackedPythonManifest(fs,root,options.signal,chunks(file)));
   return result&&{...result.value,revision:result.revision};
  }catch(error){await snapshot?.close();throw error;}
 },getSnapshot(scope:string,options:{signal:AbortSignal;maxBytes:number}){
  return read(scope,options,async file=>{
   let value:unknown;
   for await(const item of jsonValues(chunks(file),new Budget(resolveJqLimits({maxInputBytes:options.maxBytes}),options.signal),{profile:'javascript'}))value=item;
   return value;
  });
 }};
}
