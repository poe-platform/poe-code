import {FsError,resolveFusePath,resolveFuseParent,type FuseCreatedEntry} from '@poe-code/safe-fs/runtime-core';
import {interruptible} from 'safe-bash-contracts/runtime-control';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {readPythonPackageFile} from './package-file.js';
import {pythonStorageDirectory} from './storage-directory.js';
import type {PythonPackageContext} from './provisioning.js';

/** Authenticate anonymous caller-owned storage before conditional publication. */
export async function stagePythonPackage(
 context:PythonPackageContext,directory:string,body:AsyncIterable<Uint8Array>,maxBytes:number,
 progress?:((bytes:number)=>void),verify?:((key:string)=>void),publish?:(key:string)=>string,
){
 const {fs,signal}=context;
 if(!fs.createAnonymous||!fs.write||publish&&!fs.publish)throw new FsError('ENOTSUP',{message:'Python packages require anonymous storage and atomic publication'});
 const parent=await resolveFusePath(fs,await pythonStorageDirectory(context,directory,'anonymousFiles'),{signal});
 let owned:FuseCreatedEntry;
 try{owned=await fs.createAnonymous(parent.ino,0o600,{signal});}finally{await parent.forget();}
 let closing:Promise<void>|undefined;
 const close=()=>closing??=(async()=>{try{await fs.release(owned.ino,owned.fh);}finally{await fs.forget(owned.ino,1);}})();
 try{
  let count=0;
  const iterator=body[Symbol.asyncIterator]();let ended=false;
  try{while(true){
   const next=await interruptible(Promise.resolve().then(()=>{signal.throwIfAborted();return iterator.next();}),signal);
   signal.throwIfAborted();
   if(next.done){ended=true;break;}
   const bytes=next.value;
   if(!(bytes instanceof Uint8Array))throw new TypeError('Python package body must yield bytes');
   if(count+bytes.length>maxBytes)throw new Error('Package download exceeds maxDownloadBytes');
   for(let offset=0;offset<bytes.length;){
    const chunk=bytes.subarray(offset,offset+65536),written=await fs.write!(owned.ino,owned.fh,BigInt(count),chunk,{signal});
    if(!Number.isSafeInteger(written)||written<=0||written>chunk.length)throw new FsError('EIO');
    count+=written;offset+=written;await yieldTurn(signal);
   }
   if(bytes.length)progress?.(count);
  }}finally{
   if(!ended){const returned=Promise.resolve().then(()=>iterator.return?.());if(signal.aborted)void returned.catch(()=>{});else await interruptible(returned,signal);}
  }
  await fs.flush?.(owned.ino,owned.fh,{signal});
  const stat=await fs.getattr(owned.ino,owned.fh,{signal});
  if(stat.size!==BigInt(count))throw new Error('Python package staging size mismatch');
  const artifact=await readPythonPackageFile(fs,{...owned,release:close},signal,maxBytes,stat);
  verify?.(artifact.key);
  if(publish){
   const destination=await resolveFuseParent(fs,publish(artifact.key),{signal});
   try{
    let expected=null;
    try{const entry=await fs.lookup(destination.ino,destination.name,{signal});try{if(!entry.attr.revision)throw new FsError('ENOTSUP');expected=entry.attr.revision;}finally{await fs.forget(entry.ino,1);}}
    catch(error){if(!(error instanceof FsError)||error.code!=='ENOENT')throw error;}
    const bytes=(async function*(){for(let offset=0;offset<artifact.size;){const chunk=await artifact.read(offset,65536);offset+=chunk.length;yield chunk;}})();
    try{const published=await fs.publish!(destination.ino,destination.name,bytes,{expected,maxBytes,mode:0o600,signal});await fs.forget(published.ino,1);}
    finally{await bytes.return(undefined);}
   }finally{await destination.forget();}
  }
  return artifact;
 }catch(error){
  try{await close();}catch(cleanup){
   if(cleanup!==error&&!(error instanceof AggregateError&&error.errors.includes(cleanup)))throw new AggregateError([error,cleanup],'Python package download cleanup failed');
  }
  throw error;
 }
}
