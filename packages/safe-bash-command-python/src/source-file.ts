import {FsError,resolveFuseParent,type FuseFileSystem,type FuseInode} from '@poe-code/safe-fs/runtime-core';
import type {ByteSource} from 'safe-bash-contracts';

/** Publish a member within an already retained extraction root; never follow its final symlink. */
export async function writePythonSourceFile(fs:FuseFileSystem,root:FuseInode,path:string,source:ByteSource,mode:number|undefined,signal:AbortSignal,exclusive=false){
 if(!fs.publish)throw new FsError('ENOTSUP',{message:'Python source writes require atomic publication'});
 const parent=await resolveFuseParent(fs,path,{root,signal});
 try{
  let expected=null;
  try{
   const entry=await fs.lookup(parent.ino,parent.name,{signal});
   try{
    if(exclusive)throw new FsError('EEXIST');
    if(entry.attr.type!=='file')throw new FsError(entry.attr.type==='directory'?'EISDIR':'ELOOP');
    if(!entry.attr.revision)throw new FsError('ENOTSUP');expected=entry.attr.revision;
    mode??=(entry.attr.mode??0o644)&0o7777;
   }finally{await fs.forget(entry.ino,1);}
  }catch(error){if(!(error instanceof FsError)||error.code!=='ENOENT')throw error;}
  const result=await fs.publish(parent.ino,parent.name,source,{expected,ancestors:parent.ancestors,mode:mode??0o644,signal});
  await fs.forget(result.ino,1);
 }finally{await parent.forget();}
}
