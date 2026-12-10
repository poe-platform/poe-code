import {FsError,resolveFusePath,type FuseEntry,type FuseInode} from '@poe-code/safe-fs/runtime-core';
import type {CommandContext} from 'safe-bash-contracts';
import {resolvePath} from 'safe-bash-contracts/path';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {createPythonOwnedDirectory} from './owned-directory.js';

export interface PythonSourceSnapshot {readonly path:string;dispose():Promise<void>}

/** Copy retained source inodes into an exclusively created tree. */
export async function createPythonSourceSnapshot(source:string,directory:string,context:CommandContext,destinationRoot?:FuseInode):Promise<PythonSourceSnapshot> {
 const {fs,signal}=context;
 if(!fs.opendir||!fs.readdir||!fs.publish||!fs.mkdir||!fs.symlink||!fs.setattr)throw new FsError('ENOTSUP',{message:'Python source snapshots require bounded directory copy and metadata operations'});
 const origin=await resolveFusePath(fs,resolvePath(context.cwd,source),{signal});
 let owned:Awaited<ReturnType<typeof createPythonOwnedDirectory>>|undefined;
 try{
  if(origin.attr.type!=='directory')throw new FsError('ENOTDIR',{path:source});
  owned=await createPythonOwnedDirectory(fs,resolvePath(context.cwd,directory),'.python-source-',signal,destinationRoot);
  const copy=async(entry:FuseEntry,parent:FuseInode,name:Uint8Array,root=false):Promise<void>=>{
   signal.throwIfAborted();
   if(entry.ino===owned!.ino)return;
   const before=await fs.getattr(entry.ino,undefined,{signal});
   let result:FuseEntry|undefined;
   try{
    if(before.type==='symlink')result=await fs.symlink!(parent,name,await fs.readlink(entry.ino,{signal}),{signal});
    else if(before.type==='file'){
     const fh=await fs.open(entry.ino,{access:'read',signal});
     const bytes=(async function*(){for(let offset=0n;offset<before.size;){
      const chunk=await fs.read(entry.ino,fh,offset,Number(before.size-offset>65536n?65536n:before.size-offset),{signal});
      if(!chunk.length)throw new FsError('EIO');offset+=BigInt(chunk.length);yield chunk;await yieldTurn(signal);
     }
     const after=await fs.getattr(entry.ino,fh,before.revision===undefined?{signal}:{signal,expected:before.revision}).catch(error=>{signal.throwIfAborted();if(before.revision!==undefined&&error instanceof FsError&&error.code==='EAGAIN')throw new Error('Python source changed while copying');throw error;});
     if((before.revision===undefined)!==(after.revision===undefined)||before.size!==after.size||before.mtimeNs!==after.mtimeNs)throw new Error('Python source changed while copying');})();
     try{result=await fs.publish!(parent,name,bytes,{expected:null,mode:(before.mode??0o644)&0o7777,signal});}
     finally{try{await bytes.return(undefined);}finally{await fs.release(entry.ino,fh);}}
    }else if(before.type==='directory'){
     if(!root)result=await fs.mkdir!(parent,name,0o700,{signal});
     const target=result?.ino??parent,dh=await fs.opendir(entry.ino,{signal});
     try{
      let offset=0n;
      while(true){
       const page=await fs.readdir(entry.ino,dh,offset,64,{signal});
       if(!page.entries.length&&!page.eof)throw new FsError('EIO');
       for(const child of page.entries){
        if(child.nextOffset===offset)throw new FsError('EIO');offset=child.nextOffset;
        const text=new TextDecoder('utf-8',{fatal:true}).decode(child.name);
        if(root&&['.tox','.nox'].includes(text))continue;
        const acquired=await fs.lookup(entry.ino,child.name,{signal});
        try{await copy(acquired,target,child.name);}finally{await fs.forget(acquired.ino,1);}
        await yieldTurn(signal);
       }
       if(page.eof)break;
      }
     }finally{await fs.releasedir(entry.ino,dh);}
    }else throw new Error('Unsupported Python source entry');
    if(before.type!=='symlink')await fs.setattr!(result?.ino??parent,{
     ...(before.mode===undefined?{}:{mode:before.mode&0o7777}),
     ...(before.atimeNs===undefined?{}:{atimeNs:before.atimeNs}),
     ...(before.mtimeNs===undefined?{}:{mtimeNs:before.mtimeNs}),
    },undefined,{signal});
   }finally{if(result)await fs.forget(result.ino,1);}
  };
  await copy(origin,owned.ino,new Uint8Array(),true);await owned.check(signal);signal.throwIfAborted();
  return {path:owned.path,dispose:owned.close};
 }catch(error){try{await owned?.close();}catch(cleanup){throw new AggregateError([error,cleanup],'Python source snapshot cleanup failed');}throw error;}
 finally{await origin.forget();}
}
