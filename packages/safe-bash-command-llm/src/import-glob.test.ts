import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath, type FuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import reference from './fixtures/glob-3.9.json' with {type:'json'};
import {withFileEmbeddingEntries} from './import-files.js';
import {withEmbeddingFileGlob} from './import-glob.js';

async function fixture(){
 const fs=createMemoryFuseFileSystem();
 for(const path of ['/nested/deep','/empty'])await mkdirFusePath(fs, path,{recursive:true});
 for(const path of ['/a.txt','/.hidden.txt','/nested/a.txt','/nested/deep/b.txt','/empty/.keep'])await writeFuseFile(fs, path,new Uint8Array());
 await symlinkFusePath(fs, 'nested','/link-dir');await symlinkFusePath(fs, 'a.txt','/link-file');await symlinkFusePath(fs, 'missing','/dangling');return fs;
}
const options=(fs:FuseFileSystem)=>({fs: fs,directory:'/',signal:new AbortController().signal,maxOpenFiles:8,maxFileBytes:16*1024*1024});
test('Python pathlib traversal preserves hidden files, lexical parents and symlink rules',async()=>{
 const fs=await fixture();
 for(const [pattern,expected]of [
  ['**',['.','nested','nested/deep','empty']],
  ['**/*.txt',['a.txt','.hidden.txt','nested/a.txt','nested/deep/b.txt']],
  ['**/**/a.txt',['a.txt','nested/a.txt']],
  ['link-dir/*.txt',['link-dir/a.txt']],
  ['nested/../*.txt',['nested/../a.txt','nested/../.hidden.txt']],
  ['*.txt/',['a.txt','.hidden.txt']],
  ['link-file',['link-file']],['missing',[]]
 ] as const){
  const ids:string[]=[];
  await withEmbeddingFileGlob(options(fs),{directory:'/',pattern},async files=>{for await(const file of files)ids.push(file.id);});
  assert.deepEqual(ids.sort(),[...expected].sort(),pattern);
 }
 assert.equal((await readFuseDirectory(fs, '/')).length,7);
});
test('glob streams native directories and retires storage on early exit',async()=>{
 const fs=await fixture(),core=fs,readdir=core.readdir,releasedir=core.releasedir;let reads=0,releases=0;
 core.readdir=async(...args)=>{reads++;return readdir(...args);};
 core.releasedir=async(...args)=>{releases++;return releasedir(...args);};
 await withEmbeddingFileGlob(options(fs),{directory:'/',pattern:'**/*'},async files=>{for await(const file of files){assert.ok(file.id);break;}});
 assert.ok(reads>0);assert.ok(releases>0);assert.equal((await readFuseDirectory(fs, '/')).length,7);
});
test('glob validation and cancellation preserve errors without leftover storage',async()=>{
 const fs=await fixture();
 for(const [pattern,message]of [['.', 'tuple index out of range'],['./', 'tuple index out of range'],['',"Unacceptable pattern: ''"],['/x','Non-relative patterns are unsupported'],['a**b',"Invalid pattern: '**' can only be an entire path component"]]){
  await assert.rejects(withEmbeddingFileGlob(options(fs),{directory:'/',pattern:pattern!},async()=>{}),{message});
 }
 const controller=new AbortController();controller.abort(false);
 await assert.rejects(withEmbeddingFileGlob({...options(fs),signal:controller.signal},{directory:'/',pattern:'*'},async()=>{}),error=>error===false);
 assert.equal((await readFuseDirectory(fs, '/')).length,7);
});

test('matches every pinned Python 3.9 pathlib capture',async()=>{
 const fs=await fixture();
 for(const row of reference){
  const run=()=>withEmbeddingFileGlob(options(fs),{directory:'/',pattern:row.pattern},async files=>{const ids:string[]=[];for await(const file of files)ids.push(file.id);return ids.sort();});
  if(row.error)await assert.rejects(run(),{message:row.message});
  else assert.deepEqual(await run(),row.matches!.map(match=>match.path).sort(),row.pattern);
 }
});
test('file spools can mutate the source parent after enumeration and escaped iterators are closed',async()=>{
 const fs=await fixture();let retained:AsyncIterator<unknown>|undefined;const ids:string[]=[];
 await withEmbeddingFileGlob(options(fs),{directory:'/',pattern:'*.txt'},async files=>{
  retained=files[Symbol.asyncIterator]();
  await withFileEmbeddingEntries(options(fs),files,async entries=>{for await(const entry of entries){ids.push(entry.id);for await(const chunk of entry.input.bytes)assert.equal(chunk.length,0);}});
 });
 assert.deepEqual(ids,['a.txt','.hidden.txt']);assert.equal((await retained!.next()).done,true);
 assert.equal((await readFuseDirectory(fs, '/')).length,7);
});
test('queued cancellation during enumeration closes both iterator and private storage',async()=>{
 const fs=await fixture(),controller=new AbortController(),reason=new Error('cancel traversal');
 const core=fs,original=core.readdir,release=core.releasedir;let closed=false;
 core.readdir=async(...args)=>{const entries=await original(...args);controller.abort(reason);return entries;};
 core.releasedir=async(...args)=>{closed=true;await release(...args);};
 await assert.rejects(withEmbeddingFileGlob({...options(fs),signal:controller.signal},{directory:'/',pattern:'*'},async files=>{for await(const ignored of files)assert.fail('unexpected file');}),error=>error===reason);
 assert.equal(closed,true);assert.equal((await readFuseDirectory(fs, '/')).length,7);
});
test('multiple glob groups share one iterator and retain duplicates between groups',async()=>{
 const fs=await fixture(),ids:string[]=[];
 await withEmbeddingFileGlob(options(fs),[{directory:'/',pattern:'a.txt'},{directory:'/nested',pattern:'a.txt'}],async files=>{for await(const file of files)ids.push(file.id+':'+file.path);});
 assert.deepEqual(ids,['a.txt:/a.txt','a.txt:/nested/a.txt']);
 assert.equal((await readFuseDirectory(fs, '/')).length,7);
});
