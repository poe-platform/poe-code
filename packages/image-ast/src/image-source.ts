import {openFuseFile} from "@poe-code/safe-fs/runtime-core";
import {FsError,type FuseFileSystem} from "@poe-code/safe-fs/contracts";
import type {ImageByteSource} from "./codecs/png-storage.js";
import {UnsupportedStoredResource} from "./codecs/unsupported-storage.js";

export interface RetainedImageInput {readonly source:ImageByteSource;}

/** Scope retained identity, version verification and handle cleanup to one source operation. */
export async function withImageSource<T>(input:Uint8Array|string|RetainedImageInput|Awaited<ReturnType<typeof openFuseFile>>,fs:FuseFileSystem,signal:AbortSignal,read:(source:ImageByteSource)=>Promise<T>):Promise<T> {
 if(typeof input==="object" && "source" in input) {signal.throwIfAborted();return read(input.source);}
 if(input instanceof Uint8Array) {signal.throwIfAborted();return read({size:input.length,async read(position,length){signal.throwIfAborted();return new Uint8Array(input.subarray(position,position+length));}});}
 const handle=typeof input==="string"?await openFuseFile(fs,input,{flag:"r",signal}):input;
 const path=typeof input==="string"?input:undefined;let result:T|undefined,failure:{error:unknown}|undefined;
 try {
  signal.throwIfAborted();
  const initial={...await fs.getattr(handle.ino,handle.fh,{signal})};signal.throwIfAborted();
  if(initial.type!=="file" || initial.size<0n || initial.size>BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL",path===undefined?undefined:{path});
  if(initial.revision===undefined) throw new FsError("ENOTSUP",path===undefined?undefined:{path});
  // One bounded window per verified operation; seeking past it never fills the gap.
  let windowPosition=0, window:Uint8Array=new Uint8Array();
  const source:ImageByteSource={size:Number(initial.size),async read(position,length){
   signal.throwIfAborted();
   if(!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position<0 || length<0 || position+length>Number(initial.size)) throw new FsError("EIO",path===undefined?undefined:{path});
   if(!length) return new Uint8Array();
   if(position>=windowPosition && position+length<=windowPosition+window.length) return window.slice(position-windowPosition,position-windowPosition+length);
   const size=length<=4096?Math.min(4096,Number(initial.size)-position):length;
   const result=new Uint8Array(size);
   for(let offset=0;offset<size;) {
    signal.throwIfAborted();const bytes=await fs.read(handle.ino,handle.fh,BigInt(position+offset),size-offset,{signal});signal.throwIfAborted();
    if(!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>size-offset) throw new FsError("EIO",path===undefined?undefined:{path});
    result.set(bytes,offset);offset+=bytes.length;
   }
   if(length>4096) return result;
   windowPosition=position;window=result;
   return result.slice(0,length);
  }};
  const image=await read(source),final=await fs.getattr(handle.ino,handle.fh,{signal,expected:initial.revision});signal.throwIfAborted();
  if(initial.size!==final.size) throw new FsError("EAGAIN",{...(path===undefined?{}:{path}),message:"Image source changed while decoding"});
  result=image;
 } catch(error) {failure={error};}
 try {await handle.release();} catch(error) {if(!failure || failure.error instanceof UnsupportedStoredResource) throw error;}
 if(failure) throw failure.error;
 return result!;
}
