import {mkdirFusePath} from '@poe-code/safe-fs/runtime-core';
import {createPythonOwnedDirectory} from './owned-directory.js';
import type {PythonPackageContext} from './provisioning.js';

/** An invocation owns extracted packages until the interpreter has retired. */
export class PythonInstallationRoot {
 private initializing:Promise<Awaited<ReturnType<typeof createPythonOwnedDirectory>>>|undefined;
 private closing:Promise<void>|undefined;
 constructor(private readonly context:PythonPackageContext){}
 async path(context?:PythonPackageContext):Promise<string>{
  if(this.closing)throw new Error('Python installation root is closed');
  const owned=await (this.initializing??=(async()=>{
   const {fs,signal,cwd}=this.context;
   await mkdirFusePath(fs,cwd,{recursive:true,signal});
   const directory=await createPythonOwnedDirectory(fs,cwd,'.python-install-',signal);
   await directory.forget();return directory;
  })());
  if(context)await owned.check(context.signal,context.fs);
  else if(this.context.signal.aborted)this.context.signal.throwIfAborted();
  return owned.path;
 }
 close():Promise<void>{return this.closing??=(async()=>{const owned=await this.initializing?.catch(()=>undefined);await owned?.close();})();}
}
