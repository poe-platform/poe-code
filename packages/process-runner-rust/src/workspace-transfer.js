import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile, removeFusePath, renameFusePath, statFusePath, resolveFuseParent, openFuseFile } from '@poe-platform/safe-fs/runtime-core';
import { BytePath } from '@poe-platform/safe-fs/contracts';
import { openRealFuseFileSystem } from '@poe-platform/safe-fs/node';
import {randomUUID}from'node:crypto';import {posix as path}from'node:path';import {native}from'./native.js';
const uploadState=new WeakMap();
function nativeBytes(bytes){return Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);}

function hasCode(error,code){return typeof error==='object'&&error!==null&&Object.hasOwn(error,'code')&&error.code===code;}
async function readOptional(fs,file){try{return await readFuseFile(fs,file);}catch(error){if(hasCode(error,'ENOENT'))return null;throw error;}}
async function statOptional(fs,file){try{return await statFusePath(fs,file);}catch(error){if(hasCode(error,'ENOENT'))return null;throw error;}}
async function listFiles(fs,root,rejectSymlinks=false,exclusions){const files=[];async function visit(dir){const entries=(await readFuseDirectory(fs,dir)).map(entry=>({...entry,name:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(entry.name)}));entries.sort((a,b)=>a.name.localeCompare(b.name));for(const entry of entries){const absolutePath=path.join(dir,entry.name);if(rejectSymlinks&&entry.type==='symlink')throw new Error('Workspace download must not follow symbolic links.');if(entry.type==='directory'){if(exclusions?.excludesDirectory(path.relative(root,absolutePath)))continue;await visit(absolutePath);continue;}if(entry.type!=='file')continue;const stats=await statFusePath(fs,absolutePath);files.push({path:path.relative(root,absolutePath).split(path.sep).join('/'),absolutePath,bytes:Number(stats.size)});}}await visit(root);return files;}

export async function uploadWorkspace(env,opts){
 const local=env.fs??await openRealFuseFileSystem("/");let failed=false;try{const remote=env.remoteFs??local,workspace=env.workspaceDir??'/workspace',mb=opts.uploadMaxFileMb??opts.runner?.upload_max_file_mb??100,max=native.workspaceMaxBytes(typeof mb==='number'?mb:NaN),warn=opts.warn??console.warn,state=new native.WorkspaceState(),git=[];
 const poe=await readOptional(local,path.join(env.cwd,'.poe-code-ignore')),poeText=poe===null?'':new TextDecoder('utf-8',{ignoreBOM:true}).decode(poe),excluded=[...(opts.runner?.workspace?.exclude??[]),...(opts.workspaceExclude??[])];
 const allFiles=await listFiles(local,env.cwd,false,new native.WorkspaceIgnore([],poeText,excluded));
 for(const file of allFiles){if(path.basename(file.path)!=='.gitignore')continue;const base=path.dirname(file.path).split(path.sep).join('/');git.push({base:base==='.'?'':base,text:new TextDecoder('utf-8',{ignoreBOM:true}).decode(await readFuseFile(local,file.absolutePath))});}
 const rules=new native.WorkspaceIgnore(git,poeText,excluded),entries=[],skipped=[];
 for(const file of allFiles){if(rules.ignores(file.path))continue;const content=await readFuseFile(local,file.absolutePath),admission=state.admit(file.path,nativeBytes(content),max);if(!admission.uploaded){skipped.push({path:file.path,bytes:content.byteLength,reason:'max_size'});warn(admission.warning);continue;}entries.push({...file,bytes:content.byteLength,content});}
 const transaction=new native.UploadTransaction({workspace,upload:env.uploadDir,archive:path.join(env.uploadDir,'workspace.tar')},entries.map(entry=>entry.path));let fault;
 for(;;){const effect=transaction.next();if(effect.kind==='done'){if(!effect.success)throw fault;break;}try{let exists=false;switch(effect.kind){case'removeTree':await removeFusePath(remote,effect.path,{recursive:true,force:true});break;case'mkdir':await mkdirFusePath(remote,effect.path,{recursive:true});break;case'writeArchive':{const reply=native.workspaceTar(entries.map(entry=>({path:entry.path,bytes:nativeBytes(entry.content)})));if(reply.error!==undefined)throw new Error(reply.error);await writeFuseFile(remote,effect.path,new Uint8Array(reply.bytes.buffer,reply.bytes.byteOffset,reply.bytes.byteLength));break;}case'writeFile':{const target=path.join(effect.path,effect.relative);await mkdirFusePath(remote,path.dirname(target),{recursive:true});await writeFuseFile(remote,target,entries[effect.index].content);break;}case'stat':exists=(await statOptional(remote,effect.path))!==null;break;case'rename':await renameFusePath(remote,effect.source,effect.target);break;case'removeFile':await removeFusePath(remote,effect.path,{force:true});break;default:throw new Error('Unknown workspace upload effect');}transaction.advance(true,exists);}catch(error){const disposition=transaction.advance(false,false);if(disposition==='primary'||disposition==='replace')fault=error;}}
 uploadState.set(env,state);return{files:entries.length,bytes:entries.reduce((sum,entry)=>sum+entry.bytes,0),skipped};
}catch(error){failed=true;throw error;}finally{if(!env.fs)await local.destroy().catch(error=>{if(!failed)throw error;});}
}
async function assertSafe(fs, workspacePath, targetPath) {
    const resolvedWorkspacePath = path.resolve(workspacePath);
    const resolvedTargetPath = path.resolve(targetPath);
    const relativePath = path.relative(resolvedWorkspacePath, resolvedTargetPath);
    if (relativePath === ".." ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)) {
        throw new Error("Workspace download must remain inside the local workspace.");
    }
    let currentPath = resolvedTargetPath;
    while (true) {
        try {
            const stats = await statFusePath(fs, currentPath, { followFinal: false });
            if (stats.type === "symlink") {
                throw new Error("Workspace download must remain inside the local workspace.");
            }
        }
        catch (error) {
            if (!hasCode(error, "ENOENT")) {
                throw error;
            }
        }
        if (currentPath === resolvedWorkspacePath) {
            return;
        }
        currentPath = path.dirname(currentPath);
    }
}

async function writeAtomic(fs, workspacePath, destinationPath, data) {
    const temporaryPath = `${destinationPath}.${randomUUID()}.download-tmp`;
    await mkdirFusePath(fs, path.dirname(destinationPath), { recursive: true });
    await assertSafe(fs, workspacePath, temporaryPath);
    const parent = await resolveFuseParent(fs, temporaryPath);
    let failed = false;
    try {
        const staged = new BytePath(parent.name);
        const file = await openFuseFile(fs, staged, { root: parent.ino, flag: "wx", mode: 0o600, writeOperation: "write", ownCleanup: (await fs.getattr(parent.ino)).treeCleanup === true });
        try {
            for (let offset = 0; offset < data.length;) {
                const chunk = data.subarray(offset, offset + 65536);
                const count = await fs.write(file.ino, file.fh, BigInt(offset), chunk);
                if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length)
                    throw new Error("Invalid workspace write count.");
                offset += count;
            }
            await fs.flush?.(file.ino, file.fh);
            await file.release();
            await renameFusePath(fs, staged, new BytePath(new TextEncoder().encode(path.basename(destinationPath))), { root: parent.ino });
        }
        catch (error) {
            failed = true;
            await file.cleanup?.remove().catch(() => undefined);
            throw error;
        }
        finally {
            await Promise.allSettled([file.cleanup?.close(), file.release()]).then(results => {
                if (!failed) {
                    const failure = results.find(result => result.status === "rejected");
                    if (failure?.status === "rejected")
                        throw failure.reason;
                }
            });
        }
    }
    catch (error) {
        failed = true;
        throw error;
    }
    finally {
        await parent.forget().catch(error => { if (!failed)
            throw error; });
    }
}

export async function downloadWorkspace(env,opts){
 const local=env.fs??await openRealFuseFileSystem("/");let failed=false;try{const remote=env.remoteFs??local,workspace=env.workspaceDir??'/workspace',state=uploadState.get(env)??new native.WorkspaceState();let remoteFiles;try{remoteFiles=await listFiles(remote,workspace,true);}catch(error){if(!hasCode(error,'ENOENT'))throw error;remoteFiles=[];}const conflicts=[];let files=0,bytes=0;
 for(const file of remoteFiles){const content=await readFuseFile(remote,file.absolutePath),target=path.join(env.cwd,file.path);await assertSafe(local,env.cwd,target);const current=await readOptional(local,target),conflict=state.conflict(file.path,nativeBytes(content),current===null?undefined:nativeBytes(current));if(conflict&&opts.conflictPolicy==='refuse'){conflicts.push({path:file.path,reason:'local_modified'});continue;}await writeAtomic(local,env.cwd,target,content);state.admit(file.path,nativeBytes(content),Infinity);files++;bytes+=content.length;}
 for(const relative of state.deletions(remoteFiles.map(file=>file.path))){const target=path.join(env.cwd,relative);await assertSafe(local,env.cwd,target);const current=await readOptional(local,target);if(current===null)continue;if(opts.conflictPolicy==='refuse'&&!state.same(relative,nativeBytes(current))){conflicts.push({path:relative,reason:'local_modified'});continue;}await removeFusePath(local,target,{force:true});}
 return{files,bytes,conflicts};
}catch(error){failed=true;throw error;}finally{if(!env.fs)await local.destroy().catch(error=>{if(!failed)throw error;});}
}
