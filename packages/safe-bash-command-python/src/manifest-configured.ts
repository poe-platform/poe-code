import {createPythonPackageFileManifestStore} from './manifest-file.js';
import {pythonStorageDirectory} from './storage-directory.js';
import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';
import {sha256} from 'safe-bash-checksum-engine/sha256';
import {FsError,statFusePath,openFuseFile} from '@poe-code/safe-fs/runtime-core';
import type {PythonPackageContext} from './provisioning.js';

/** Keep installed manifests in durable caller storage when the download cache cannot own them. */
export async function createConfiguredPythonManifestStore(context:PythonPackageContext,directory:string,filename:string,maxBytes:number,maxCacheBytes:number|undefined){
 const {fs,signal,cwd}=context;
 const native=await pythonStorageDirectory(context,directory,'anonymousFiles')===directory&&await pythonStorageDirectory(context,directory,'atomicPublication')===directory;
 const root=native?directory:cwd+'/.python-packages/manifests/'+bytesToHex(sha256(new TextEncoder().encode(directory)));
 const store=createPythonPackageFileManifestStore({fs,directory:root,filename,...maxCacheBytes===undefined?{}:{maxCacheBytes}});
 if(!native){
  const stat=async(path:string)=>{try{return await statFusePath(fs,path,{signal,followFinal:false});}catch(error){if(!(error instanceof FsError)||error.code!=='ENOENT')throw error;return undefined;}};
  if(await stat(root+'/'+filename))return store;
  const legacy=await stat(directory+'/'+filename);
  if(!legacy)return store;
  if(legacy.type!=='file'||legacy.size>BigInt(maxBytes===Infinity?Number.MAX_SAFE_INTEGER:maxBytes))throw new Error('Invalid legacy Python package manifest');
  const file=await openFuseFile(fs,directory+'/'+filename,{flag:'r',signal});
  const source=(async function*(){for(let offset=0n;offset<legacy.size;){const bytes=await fs.read(file.ino,file.fh,offset,Number(legacy.size-offset>65536n?65536n:legacy.size-offset),{signal});if(!bytes.length)throw new Error('Truncated legacy Python manifest');offset+=BigInt(bytes.length);yield bytes;}})();
  try{await store.compareAndSetSource!(filename,undefined,source,{signal,maxBytes});}finally{try{await source.return(undefined);}finally{await file.release();}}
 }
 return store;
}
