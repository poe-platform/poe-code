import {FsError,resolveFusePath,type FuseDirectoryCreation,type FuseFileSystem,type FuseTreeCleanup,type FuseInode} from '@poe-code/safe-fs/runtime-core';
import {resolvePath} from 'safe-bash-contracts/path';

let serial=0;
/** Retain a created directory and independent cleanup authority for its lifetime. */
export async function createPythonOwnedDirectory(fs:FuseFileSystem,directory:string,prefix:string,signal:AbortSignal,root?:FuseInode){
 if(!fs.mkdir||!fs.checkTreeCleanup)throw new FsError('ENOTSUP',{message:'Python requires conditional caller-owned directories'});
 const parent=await resolveFusePath(fs,root?'/':directory,{signal,...root?{root}:{}});
 let entry:FuseDirectoryCreation|undefined,cleanup:FuseTreeCleanup|undefined,path='',name=new Uint8Array();
 try{
  for(let attempt=0;attempt<16;attempt++){
   const component=prefix+ ++serial;name=new TextEncoder().encode(component);
   path=resolvePath(root?directory:new TextDecoder('utf-8',{fatal:true}).decode(parent.canonicalPath.bytes()),component);
   try{entry=await fs.mkdir(parent.ino,name,0o700,{signal,ownCleanup:true,ancestors:parent.ancestors});}
   catch(error){signal.throwIfAborted();if(error instanceof FsError&&error.code==='EEXIST')continue;throw error;}
   cleanup=entry.cleanup;
   break;
  }
  if(!entry||!cleanup)throw new Error('Python private directory names exhausted');
 }catch(error){try{if(entry)await fs.forget(entry.ino,1);}finally{await parent.forget();}throw error;}
 const owned=entry,lease=cleanup;
 let closing:Promise<void>|undefined,forgetting:Promise<void>|undefined;
 const forget=()=>forgetting??=(async()=>{try{await fs.forget(owned.ino,1);}finally{await parent.forget();}})();
 return {path,ino:owned.ino,ancestors:[...parent.ancestors,{parent:parent.ino,name,ino:owned.ino}],forget,async check(signal?:AbortSignal,view=fs){
  const current=await resolveFusePath(view,path,signal?{signal}:{});
  try{
   if(!view.checkTreeCleanup)throw new FsError('ENOTSUP');
   await view.checkTreeCleanup(lease,current.ino,signal?{signal}:{});
  }catch(error){throw new Error('Python directory identity changed',{cause:error});}
  finally{await current.forget();}
 },close(){return closing??=(async()=>{
  let failure:unknown;
  try{await lease.remove();}catch(error){failure=error;}
  try{await lease.close();}catch(error){failure??=error;}
  try{await forget();}catch(error){failure??=error;}
  if(failure instanceof FsError&&failure.code==='EAGAIN')throw new Error('Python directory identity changed',{cause:failure});
  if(failure)throw failure;
 })();}};
}
