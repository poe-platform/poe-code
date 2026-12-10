import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {sha256} from 'safe-bash-checksum-engine/sha256';
import {FsError,openFuseFile,type FuseFileSystem,type FuseFileHandle,type FuseInode,type FuseStat} from '@poe-code/safe-fs/runtime-core';
import {stagePythonPackage} from './package-download.js';
import type {PythonPackageContext} from './provisioning.js';

/** Authenticate a retained artifact without materializing it. Ownership transfers to the returned artifact. */
export async function readPythonPackageFile(fs:FuseFileSystem,file:{ino:FuseInode;fh:FuseFileHandle;release():Promise<void>},signal:AbortSignal,maxBytes:number,expected?:FuseStat) {
 try {
  signal.throwIfAborted();
  const state=await fs.getattr(file.ino,file.fh,expected?.revision===undefined?{signal}:{signal,expected:expected.revision}).catch(error=>{signal.throwIfAborted();if(expected?.revision!==undefined&&error instanceof FsError&&error.code==='EAGAIN')throw new Error('Canonical Python wheel changed');throw error;});
  if(expected&&(expected.revision===undefined)!==(state.revision===undefined))throw new Error('Canonical Python wheel changed');
  const revision=expected?.revision??state.revision;
  if(state.type!=='file'||state.size<0n||state.size>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Invalid canonical Python wheel');
  const size=Number(state.size);
  if(size>maxBytes)throw new Error('Canonical package exceeds maxDownloadBytes');
  const check=async()=>{
   signal.throwIfAborted();
   const current=await fs.getattr(file.ino,file.fh,revision===undefined?{signal}:{signal,expected:revision}).catch(error=>{signal.throwIfAborted();if(revision!==undefined&&error instanceof FsError&&error.code==='EAGAIN')throw new Error('Canonical Python wheel changed');throw error;});
   if((revision===undefined)!==(current.revision===undefined)||state.size!==current.size||state.mtimeNs!==current.mtimeNs||state.ctimeNs!==current.ctimeNs)throw new Error('Canonical Python wheel changed');
  };
  const read=async(offset:number,length:number)=>{
   await check();
   if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0)throw new RangeError('Invalid canonical package read');
   const count=Math.min(length,Math.max(0,size-offset));
   if(!count)return new Uint8Array(0);
   const bytes=Uint8Array.from(await fs.read(file.ino,file.fh,BigInt(offset),count,{signal}));
   if(!bytes.length||bytes.length>count)throw new Error('Invalid canonical package read');
   await check();return bytes;
  };
  const hash=sha256.create();
  try {
   for(let offset=0,pulls=0;offset<size;){if(++pulls%16===0)await yieldTurn(signal);const bytes=await read(offset,65536);hash.update(bytes);offset+=bytes.length;}
   await check();return {key:bytesToHex(hash.digest()),size,read,close:()=>file.release()};
  }finally{hash.destroy();}
 }catch(error){try{await file.release();}catch(cleanup){if(cleanup!==error)throw new AggregateError([error,cleanup],'Python artifact admission cleanup failed');}throw error;}
}

/** Open canonical identity once; all reads and observations use that handle. */
export async function openPythonPackageFile(context:PythonPackageContext,path:string,maxBytes:number,expected?:FuseStat):Promise<Awaited<ReturnType<typeof readPythonPackageFile>>> {
 const {fs,signal}=context;
 const file=await openFuseFile(fs,path,{flag:'r',signal});
 let staged:Awaited<ReturnType<typeof stagePythonPackage>>|undefined;
 try{
  if((await fs.fileInfo?.(file.ino,file.fh,{signal}))?.seekable===false){
   const before=await fs.getattr(file.ino,file.fh,expected?.revision===undefined?{signal}:{signal,expected:expected.revision}).catch(error=>{signal.throwIfAborted();if(expected?.revision!==undefined&&error instanceof FsError&&error.code==='EAGAIN')throw new Error('Canonical Python wheel changed');throw error;});
   if(expected&&(expected.revision===undefined)!==(before.revision===undefined))throw new Error('Canonical Python wheel changed');
   const revision=expected?.revision??before.revision;
   if(before.type!=='file'||before.size<0n||before.size>BigInt(Number.MAX_SAFE_INTEGER)||Number(before.size)>maxBytes)throw new Error('Invalid canonical Python wheel');
   const body=(async function*(){
    for(let offset=0n;offset<before.size;){
     const length=Number(before.size-offset>65536n?65536n:before.size-offset);
     const bytes=await fs.read(file.ino,file.fh,offset,length,{signal});
     if(!bytes.length)throw new Error('Truncated canonical Python wheel');
     if(bytes.length>length)throw new Error('Invalid canonical package read');
     offset+=BigInt(bytes.length);yield bytes;
    }
    const after=await fs.getattr(file.ino,file.fh,revision===undefined?{signal}:{signal,expected:revision}).catch(error=>{signal.throwIfAborted();if(revision!==undefined&&error instanceof FsError&&error.code==='EAGAIN')throw new Error('Canonical Python wheel changed');throw error;});
    if((revision===undefined)!==(after.revision===undefined)||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)throw new Error('Canonical Python wheel changed');
   })();
   try{staged=await stagePythonPackage(context,context.cwd,body,maxBytes);}finally{await body.return(undefined);}
   await file.release();
   return staged;
  }
 }catch(error){
  const errors=[error];
  try{await file.release();}catch(cleanup){if(cleanup!==error)errors.push(cleanup);}
  try{await staged?.close();}catch(cleanup){if(!errors.includes(cleanup))errors.push(cleanup);}
  if(errors.length>1)throw new AggregateError(errors,'Python artifact admission cleanup failed');
  throw error;
 }
 return readPythonPackageFile(fs,file,signal,maxBytes,expected);
}
