import {sha256} from 'safe-bash-checksum-engine/sha256';
import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';
import {resolveFusePath,type FuseEntry} from '@poe-code/safe-fs/runtime-core';
import {writePythonSourceFile} from './source-file.js';
import {FsError} from 'safe-bash-contracts';
import {resolvePath,basename} from 'safe-bash-contracts/path';
import {openPythonPackageFile} from './package-file.js';
import type {PythonPackageContext} from './provisioning.js';

export interface PythonBuiltWheel {
 readonly url:string;
 readonly digest:string;
 readonly size:number;
}

export interface PythonWheelArtifact {
 readonly key:string;
 readonly size:number;
 read(offset:number,length:number):Uint8Array|Promise<Uint8Array>;
 close?():Promise<void>;
}

/** Consume a retained wheel (or open a build result) and publish caller-owned bytes. */
export async function publishPythonBuildWheel(source:string|{filename:string;artifact:PythonWheelArtifact},directory:string,maxBytes:number,context:PythonPackageContext):Promise<PythonBuiltWheel> {
 const {fs,signal}=context,settings={signal};
 let artifact=typeof source==='string'?undefined:source.artifact;
 let reading:Promise<Uint8Array>|undefined;
 try{
  signal.throwIfAborted();
  if(maxBytes!==Infinity&&(!Number.isSafeInteger(maxBytes)||maxBytes<0))throw new RangeError('Invalid Python wheel size limit');
  const filename=typeof source==='string'?basename(source):source.filename;
  if(basename(filename)!==filename||!filename.endsWith('.whl')||filename.includes('\\')||filename.includes('\0'))throw new TypeError('Invalid Python build wheel filename');
  if(!fs.mkdir||!fs.publish)throw new FsError('ENOTSUP',{message:'Python wheel publication requires directory creation and atomic publication'});
  if(typeof source==='string')artifact=await openPythonPackageFile(context,resolvePath(context.cwd,source),maxBytes);
  if(!artifact)throw new Error('Python wheel publication requires retained source reads');
  if(artifact.size>maxBytes)throw new Error('Canonical package exceeds maxDownloadBytes');
  const retained=artifact;
  const root=await resolveFusePath(fs,resolvePath(context.cwd,directory),settings);
  let target:FuseEntry|undefined;
  try{
   const name=new TextEncoder().encode(artifact.key);
   try{target=await fs.mkdir(root.ino,name,0o700,settings);}
   catch(error){if(!(error instanceof FsError)||error.code!=='EEXIST')throw error;target=await fs.lookup(root.ino,name,settings);}
   if(target.attr.type!=='directory')throw new Error('Python wheel publication directory changed');
   const output=resolvePath(new TextDecoder('utf-8',{fatal:true}).decode(root.canonicalPath.bytes()),artifact.key,filename);
  const body=async function*(){const hash=sha256.create();try{
   for(let offset=0;offset<retained.size;){const bytes=await (reading=Promise.resolve(retained.read(offset,Math.min(65536,retained.size-offset))));if(!bytes.length||bytes.length>Math.min(65536,retained.size-offset))throw new Error('Invalid Python wheel read');offset+=bytes.length;hash.update(bytes);yield bytes;}
   if(bytesToHex(hash.digest())!==retained.key)throw new Error('Built Python wheel integrity mismatch');
  }finally{hash.destroy();}};
   const bytes=body();
   try{await writePythonSourceFile(fs,target.ino,filename,bytes,0o600,signal);}
   finally{await bytes.return(undefined);}
   return {url:'file://'+output.split('/').map(encodeURIComponent).join('/'),digest:retained.key,size:retained.size};
  }finally{try{if(target)await fs.forget(target.ino,1);}finally{await root.forget();}}
 }finally{try{await reading?.catch(()=>{});}finally{await artifact?.close?.();}}
}
