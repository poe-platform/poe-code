import {FsError,statFusePath,type FuseStat} from '@poe-code/safe-fs/runtime-core';
import {dirname} from 'safe-bash-contracts/path';
import type {PythonPackageContext} from './provisioning.js';

/** Select caller storage using the actual directory's owning backend admission. */
export async function pythonStorageDirectory({fs,signal,cwd}:PythonPackageContext,directory:string,operation:'treeCleanup'|'anonymousFiles'|'atomicPublication'):Promise<string>{
 let stat:FuseStat;
 for(let path=directory;;path=dirname(path)){
  try{stat=await statFusePath(fs,path,{signal});break;}
  catch(error){if(!(error instanceof FsError)||error.code!=='ENOENT'||path==='/')throw error;}
 }
 return stat[operation]===true?directory:cwd;
}
