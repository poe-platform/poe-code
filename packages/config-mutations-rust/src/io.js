import {statFusePath,writeFuseFile,renameFusePath,removeFusePath} from '@poe-code/safe-fs/runtime-core';
import {native} from './native.js';
import {randomUUID} from 'node:crypto';
import {writeWalk} from './path.js';
function hasCode(error,code){return typeof error==='object'&&error!==null&&Object.hasOwn(error,'code')&&error.code===code;}
// Internal platform adapter for config/template/restore handlers. The core owns
// retry and cleanup policy; temporaryPath is injected for deterministic tests.
export async function writeAtomically(context,target,content,{temporaryPath=()=>`${target}.mutation-tmp-${process.pid}-${randomUUID()}`}={}){
 const machine=new native.ConfigAtomicMachine(target,content,writeWalk(target,context.homeDir,context.paths)),errors=[];let request=machine.start();
 while(true){
  if(request.kind==='done')return;
  if(request.kind==='error'){if(Object.hasOwn(request,'token'))throw errors[request.token];throw Error(request.message);}
  let response;
  try{switch(request.kind){
   case 'lstat':response={kind:'link',flag:(await statFusePath(context.fs,request.path,{followFinal:false})).type === "symlink"};break;
   case 'tempPath':{const path=temporaryPath();response={kind:'temp',path,walk:writeWalk(path,context.homeDir,context.paths)};break;}
   case 'writeFile':await writeFuseFile(context.fs,request.path,new TextEncoder().encode(request.content),{flag:'wx'});response={kind:'unit'};break;
   case 'rename':await renameFusePath(context.fs,request.from,request.to);response={kind:'unit'};break;
   case 'unlink':await removeFusePath(context.fs,request.path);response={kind:'unit'};break;
   default:throw Error(`Unknown atomic filesystem request: ${request.kind}`);
  }}catch(error){
   if(request.kind==='lstat'&&hasCode(error,'ENOENT'))response={kind:'missing'};
   else{
    let exists=false;
    if(request.kind==='writeFile'||request.kind==='rename'||request.kind==='lstat'&&request.retryable)exists=hasCode(error,'EEXIST');
    else if(request.kind==='unlink')hasCode(error,'ENOENT');
    const token=errors.length;errors.push(error);response={kind:'failure',token,exists};
   }
  }
  request=machine.respond(response);
 }
}
