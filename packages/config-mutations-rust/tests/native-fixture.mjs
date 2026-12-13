import {afterEach} from 'node:test';
import {createMemoryFuseFileSystem} from "@poe-platform/safe-fs/fs/memory";
import {mkdirFusePath,writeFuseFile,readFuseFile,readFuseDirectory,statFusePath,posixPath} from "@poe-platform/safe-fs/runtime-core";
const owned=new Set();
afterEach(async()=>{const values=[...owned];owned.clear();for(const fs of values)await fs.destroy();});
export async function fixture(initial={},settings={}){
 const storage=createMemoryFuseFileSystem();owned.add(storage);
 const fs={...storage};
 await mkdirFusePath(fs,'/home/k',{recursive:true});
 for(const [path,content]of Object.entries({'/home/k/keep':'value',...initial})){
  await mkdirFusePath(fs,content===null?path:posixPath.dirname(path),{recursive:true});
  if(content!==null)await writeFuseFile(fs,path,new TextEncoder().encode(content));
 }
 const events=settings.events??[];
 for(const method of ['lookup','getattr','read','write','create','mkdir','rename','unlink','rmdir','opendir','readdir','releasedir','setattr']){
  const operation=fs[method];if(!operation)continue;
  fs[method]=async(...args)=>{events.push([method]);if(settings.fail?.[method])throw settings.fail[method];return operation(...args);};
 }
 if(settings.noRm)delete fs.rmdir;if(settings.noChmod)delete fs.setattr;
 const context={fs,homeDir:'/home/k',dryRun:settings.dryRun,templates:settings.templates,observers:{onStart(d){events.push(['start',d]);},onComplete(d,o){events.push(['complete',d,o]);},onError(d,e){events.push(['error',d,e.message]);}}};
 if(settings.mapper)context.pathMapper={mapTargetDirectory({targetDirectory}){events.push(['map',targetDirectory]);return settings.mapper;}};
 return {context,events,storage};
}
export async function readText(fs,path){return new TextDecoder('utf-8',{ignoreBOM:true}).decode(await readFuseFile(fs,path));}
export async function exists(fs,path){try{await statFusePath(fs,path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
export async function names(fs,path){return (await readFuseDirectory(fs,path)).map(entry=>new TextDecoder().decode(entry.name));}
export async function readTree(fs,path='/'){
 const result={};for(const entry of await readFuseDirectory(fs,path)){
  const child=posixPath.join(path,new TextDecoder().decode(entry.name));
  if(entry.type==='directory')Object.assign(result,await readTree(fs,child));
  else if(entry.type==='file'){
   try {result[child]=await readText(fs,child);}catch(error){
    if(error.code!=='EACCES')throw error;
    const attr=await statFusePath(fs,child);result[child]={error:error.code,mode:attr.mode,size:attr.size};
   }
  }
 }return result;
}
