import {withImageSource,type ImageByteSource} from "@poe-code/image-ast/portable";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {FsError} from "@poe-code/safe-fs/contracts";
import {scopeFuseFileSystem,resolveFusePublicationTarget,statFusePath,type FusePublicationTarget} from "@poe-code/safe-fs/runtime-core";
import {resolvePath} from "safe-bash-contracts/path";
import {runInternalYieldCheckpoint} from "safe-bash-contracts/yield";
import {writeFileOutput} from "safe-bash-contracts/filesystem-output-budget";
import type {CommandContext} from "safe-bash-contracts/command";
import {createIdentifyReader,type IdentifyFileInput,type IdentifyInspection} from "./identify-reader.js";
import {performImage,runImageSteps,ImageStorageFailure,type SipsImageBackend} from "./image-backend.js";
import {StoredSipsImages,type SipsPayload,type SipsImage} from "./stored-image-backend.js";
import type {SipsCliResult} from "./index.js";

export interface SipsFileInput extends IdentifyFileInput {readonly registerCleanup?:CommandContext["registerCleanup"];readonly memoryBudget?:CommandContext["memoryBudget"];}
export type SipsInputReader=(path:string,mutation:boolean)=>Promise<IdentifyInspection|undefined>;
type FileRunner=(argv:readonly string[],files:Map<string,SipsPayload>,backend:SipsImageBackend<SipsPayload,SipsImage>,read:SipsInputReader)=>Promise<SipsCliResult>;
const missing=(error:unknown):boolean=>error instanceof FsError&&["ENOENT","ENOTDIR","EISDIR","EACCES","EPERM"].includes(error.code);

export async function runSipsFiles(argv:readonly string[],input:SipsFileInput,signal:AbortSignal,run:FileRunner):Promise<SipsCliResult>{
 runInternalYieldCheckpoint(signal);
 const fs=scopeFuseFileSystem(input.filesystem,()=>runInternalYieldCheckpoint(signal),signal),io={signal},context={fs,signal,...(input.registerCleanup?{registerCleanup:input.registerCleanup}:{})};
 const memoryBudget=input.memoryBudget?{reserve(bytes:number){try{return input.memoryBudget!.reserve(bytes);}catch(error){throw new ImageStorageFailure(error);}}}:undefined;
 const storageContext={fs,cwd:input.cwd,env:{},signal,...(memoryBudget?{memoryBudget}:{})};
 const pixels=new PagedStorage(storageContext),payloads=new PagedStorage(storageContext),images=new StoredSipsImages(pixels,payloads,signal,fs,input.cwd);
 const files=new Map<string,SipsPayload>(),original=new Map<string,SipsPayload>(),resolutions=new Map<string,FusePublicationTarget>();
 let total=0,inspectedTotal=0,failed=true;
 const charge=(size:number)=>{total+=size;input.inputBudget?.check(total);};
 const inspect=createIdentifyReader({...input,inputBudget:{check(size){charge(size-inspectedTotal);inspectedTotal=size;}}},signal);
 const size=(bytes:SipsPayload)=>bytes instanceof Uint8Array?bytes.length:bytes.size;
 const prepareOutput=async(path:string):Promise<FusePublicationTarget>=>{
  const retained=resolutions.get(path);if(retained)return retained;
  const target=await resolveFusePublicationTarget(fs,path,io);
  if(target.entry&&target.entry.attr.type!=="file")throw new FsError("EINVAL",{path});
  if(target.entry&&target.entry.attr.revision===undefined)throw new FsError("ENOTSUP",{path});
  resolutions.set(path,target);return target;
 };
 const inspectPayload=async(bytes:SipsPayload):Promise<IdentifyInspection>=>{
  try{const metadata=await runImageSteps(performImage(images.backend.metadata(bytes)),signal);return {metadata,size:size(bytes)};}
  catch(error){signal.throwIfAborted();if(error instanceof FsError||error instanceof ImageStorageFailure)throw error;return {error};}
 };
 const read:SipsInputReader=async(path,mutation)=>{
  if(!mutation)return inspect(path,path,undefined,false);
  const pending=files.get(path);if(pending){const initial=original.get(path);if(initial)charge(size(initial));return inspectPayload(pending);}
  const absolute=resolvePath(input.cwd,path);let bytes:SipsPayload;
  try{
   await prepareOutput(absolute);
   bytes=await withImageSource(absolute,fs,signal,async source=>{charge(source.size);return images.retain(images.chunks(source));});
  }catch(error){if(missing(error))return undefined;throw error;}
  files.set(path,bytes);original.set(path,bytes);return inspectPayload(bytes);
 };
 const publish=async(path:string,source:ImageByteSource,last:boolean,guards:readonly FusePublicationTarget[]):Promise<void>=>{
  if(!fs.publish)throw new FsError("ENOTSUP",{path});
  const target=await prepareOutput(path),expected=target.entry;
  if(expected?.attr.preserveIdentityPublication===false&&expected.attr.nlink!==1n)throw new FsError("ENOTSUP",{path});
  let complete=false;
  const chunks=(async function*(){
   for await(const bytes of images.chunks(source)){
    await writeFileOutput(context,bytes,async()=>{});yield bytes;
   }
   if(last)await payloads.close();runInternalYieldCheckpoint(signal);complete=true;
  })();
  try{
   await fs.publish(target.parent,target.name,chunks,{expected:expected?.attr.revision??null,
    ancestors:guards.flatMap(guard=>guard.ancestors),preserveIdentity:expected!==undefined&&expected.attr.preserveIdentityPublication!==false,
    ...(expected?.attr.mode===undefined?{}:{mode:expected.attr.mode&0o7777}),signal});
   if(!complete)throw new FsError("EIO",{path,message:"Image publisher did not consume output"});
  }finally{await chunks.return();}
 };
 const cleanup=async()=>{let failure:unknown;try{await pixels.close();}catch(error){failure=error;}try{await payloads.close();}catch(error){failure??=error;}try{await fs.destroy();}catch(error){failure??=error;}if(!failed&&failure)throw failure;};
 try{
  const normalized=[...argv];
  for(let index=0;index<normalized.length;index++){
   if(normalized[index]!=="-o"&&normalized[index]!=="--out")continue;
   const target=normalized[index+1];if(!target||target.endsWith("/"))continue;
   try{if((await statFusePath(fs,resolvePath(input.cwd,target),io)).type==="directory")normalized[index+1]=target+"/";}
   catch(error){if(!(error instanceof FsError)||!["ENOENT","ENOTDIR"].includes(error.code))throw error;}
  }
  const result=await run(normalized,files,images.backend,read);
  await pixels.close();
  // Aliased operands were read before publication. Publish the last result once,
  // retaining every operand's guard so an earlier alias cannot hide a race.
  const outputs:{path:string;bytes:SipsPayload;guards:FusePublicationTarget[]}[]=[];
  for(const [path,bytes]of files){
   if(original.get(path)===bytes)continue;
   const absolute=resolvePath(input.cwd,path);
   const resolution=await prepareOutput(absolute),guards=[resolution];
   if(resolution){
    const prior=outputs.findIndex(output=>output.guards.some(guard=>guard.parent===resolution.parent&&guard.name.length===resolution.name.length&&guard.name.every((byte,index)=>byte===resolution.name[index])||guard.entry!==undefined&&guard.entry.ino===resolution.entry?.ino));
    if(prior>=0){guards.push(...outputs[prior]!.guards);outputs.splice(prior,1);}
   }
   outputs.push({path:absolute,bytes,guards});
  }
  let lastSource=-1;for(let index=0;index<outputs.length;index++)if(!(outputs[index]!.bytes instanceof Uint8Array))lastSource=index;
  if(lastSource===-1)await payloads.close();
  for(const [index,{path,bytes,guards}]of outputs.entries()){
   const source:ImageByteSource=bytes instanceof Uint8Array?{size:bytes.length,async read(position,length){return bytes.slice(position,position+length);}}:bytes;
   await publish(path,source,index===lastSource,guards);
  }
  failed=false;return result;
 }catch(error){if(error instanceof ImageStorageFailure)throw error.reason;throw error;}finally{try{await cleanup();}finally{images.close();}}
}
