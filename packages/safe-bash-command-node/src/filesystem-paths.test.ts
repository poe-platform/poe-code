import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile, symlinkFusePath, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

test('filesystem calls traverse symlinks before dotdot and preserve trailing slash errors',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await mkdirFusePath(fs,'/base/real/sub',{recursive:true});
    await symlinkFusePath(fs,'/base/real/sub','/alias');
    await writeFuseFile(fs,'/file',new TextEncoder().encode('root'));
    await writeFuseFile(fs,'/base/real/file',new TextEncoder().encode('physical'));
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',`
        const fs=require('fs');
        console.log(fs.readFileSync('/alias/../file','utf8'),fs.statSync('/alias/../file').size);
        console.log(await fs.promises.readFile('/alias/../file','utf8'));
        let text='';for await(const chunk of fs.createReadStream('/alias/../file',{encoding:'utf8'}))text+=chunk;
        console.log(text);
        fs.writeFileSync('/alias/../file','updated');
        await require('stream/promises').pipeline(require('stream').Readable.from(['streamed']),fs.createWriteStream('/alias/../streamed'));
        fs.mkdirSync('/alias/../created');
        for(const path of ['/missing/../file','/alias/../file/','']){
          console.log(fs.existsSync(path));
          try{fs.readFileSync(path);throw new Error('accepted invalid path');}catch(error){console.log(error.code);}
        }
        try{fs.writeFileSync('/missing/../file','wrong');throw new Error('wrote through missing directory');}catch(error){console.log(error.code);}
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,'physical 8\nphysical\nphysical\nfalse\nENOENT\nfalse\nENOTDIR\nfalse\nENOENT\nENOENT\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/file')),'root');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/base/real/file')),'updated');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/base/real/streamed')),'streamed');
    assert.equal((await statFusePath(fs,'/base/real/created')).type,'directory');
  }finally{await fs.destroy();}
});

test('entry and module filenames retain Node lexical resolution while filesystem calls stay physical',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await mkdirFusePath(fs,'/deep/sub',{recursive:true});
    await symlinkFusePath(fs,'/deep/sub','/alias');
    await writeFuseFile(fs,'/main.cjs',new TextEncoder().encode(`console.log(__filename,require('/alias/../module.cjs'),require('fs').readFileSync('/alias/../module.cjs','utf8'));`));
    await writeFuseFile(fs,'/module.cjs',new TextEncoder().encode('module.exports="root"'));
    await writeFuseFile(fs,'/deep/module.cjs',new TextEncoder().encode('physical data'));
    const result=await createNodeCommand().execute({
      command:'node',args:['/alias/../main.cjs'],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,'/main.cjs root physical data\n');
  }finally{await fs.destroy();}
});

test('child cwd is canonicalized after physical symlink traversal before shell dispatch',async()=>{
  const fs=createMemoryFuseFileSystem();let childCwd='',stdout='',stderr='';
  try{
    await mkdirFusePath(fs,'/deep/sub',{recursive:true});
    await symlinkFusePath(fs,'/deep/sub','/alias');
    const result=await createNodeCommand().execute({
      command:'node',args:['-e',`require('child_process').execFileSync('pwd',[],{cwd:'/alias/..'});console.log(process.cwd());`],
      fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
      invoke:async(_command,_args,options)=>{childCwd=options?.cwd??'';return {exitCode:0};},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(childCwd,'/deep');
    assert.equal(stdout,'/\n');
  }finally{await fs.destroy();}
});
