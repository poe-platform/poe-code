import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem(); let stdout = '', stderr = '';
  try {
    await mkdirFusePath(fs, '/work'); await symlinkFusePath(fs, '/work', '/alias');
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/work', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('file URLs use the shared virtual filesystem through sync, callback, promise and stream APIs', async () => {
  const result = await run(`
    import fs from 'node:fs'; import {pathToFileURL} from 'node:url';
    const file=pathToFileURL('/work/café #%.txt'),dir=new URL('file:///work/');
    fs.writeFileSync(file,'first');console.log(fs.readFileSync(file,'utf8'),fs.existsSync(file));
    fs.accessSync(file);await fs.promises.access(file);
    console.log(fs.statSync(file).size,(await fs.promises.lstat(file)).size);
    console.log(fs.readdirSync(dir,{withFileTypes:true})[0].parentPath);
    console.log(fs.realpathSync(new URL('file:///alias/caf%C3%A9%20%23%25.txt')));
    console.log(fs.readlinkSync(new URL('file:///alias')));
    const callback=(fn,...args)=>new Promise((resolve,reject)=>fn(...args,(error,value)=>error?reject(error):resolve(value)));
    await callback(fs.writeFile,file,'callback');console.log(await callback(fs.readFile,file,'utf8'));
    await callback(fs.access,file);console.log((await callback(fs.stat,file)).size,(await callback(fs.lstat,file)).size);
    console.log((await callback(fs.readdir,dir)).join(','));
    console.log(await callback(fs.realpath,file),await callback(fs.realpath.native,file));
    const fd=await callback(fs.open,file,'r');console.log(fs.readFileSync(fd,'utf8'));fs.closeSync(fd);
    const other=fs.openSync(file);fs.closeSync(other);
    await fs.promises.writeFile(file,'promise');console.log(await fs.promises.readFile(file,'utf8'));
    const output=fs.createWriteStream(file);output.end('stream');await require('stream/promises').finished(output);
    const input=fs.createReadStream(file,null);let text='';for await(const chunk of input)text+=chunk;
    console.log(text,input.path);
    const folder=new URL('file:///work/folder');fs.mkdirSync(folder);fs.rmdirSync(folder);
    await callback(fs.unlink,file);console.log(fs.existsSync(file));fs.writeFileSync(file,'again');fs.unlinkSync(file);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'first true\n5 5\n/work/\n/work/café #%.txt\n/work\ncallback\n8 8\ncafé #%.txt\n/work/café #%.txt /work/café #%.txt\ncallback\npromise\nstream /work/café #%.txt\nfalse\n');
});

test('callback and stream paths capture URL spelling before caller mutation', async () => {
  const result = await run(`
    const fs=require('fs');fs.writeFileSync('/work/original','right');fs.writeFileSync('/work/other','wrong');
    const callback=(fn,...args)=>new Promise((resolve,reject)=>fn(...args,(error,value)=>error?reject(error):resolve(value)));
    for(const name of ['readFile','stat','lstat','access','realpath','open']){
      const url=new URL('file:///work/original'),done=callback(fs[name],url);url.pathname='/work/missing';
      const value=await done;
      if(name==='readFile')console.log(value.toString());else if(name==='open')fs.closeSync(value);
    }
    const directory=new URL('file:///work'),listing=callback(fs.readdir,directory);directory.pathname='/missing';await listing;
    const write=new URL('file:///work/original'),written=callback(fs.writeFile,write,'updated');write.pathname='/work/other';await written;
    const inputUrl=new URL('file:///work/original'),input=fs.createReadStream(inputUrl);inputUrl.pathname='/missing';
    let text='';for await(const chunk of input)text+=chunk;console.log(text,fs.readFileSync('/work/other','utf8'));
    const outputUrl=new URL('file:///work/output'),output=fs.createWriteStream(outputUrl);outputUrl.pathname='/missing/output';
    output.end('stream');await require('stream/promises').finished(output);
    const link=new URL('file:///alias'),resolved=callback(fs.realpath.native,link);link.pathname='/missing';console.log(await resolved);
    const deleted=new URL('file:///work/output'),removed=callback(fs.unlink,deleted);deleted.pathname='/work/other';await removed;
    console.log(fs.existsSync('/work/output'),fs.existsSync('/work/other'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'right\nupdated wrong\n/work\nfalse true\n');
});

test('file URL validation rejects remote authority and encoded slash without coercing path-like objects', async () => {
  const result = await run(`
    const fs=require('fs'),a=require('assert/strict');fs.writeFileSync('/work/file','safe');
    for(const [href,code] of [['https://example.com/work/file','ERR_INVALID_URL_SCHEME'],['file://remote/work/file','ERR_INVALID_FILE_URL_HOST'],['file:///work%2ffile','ERR_INVALID_FILE_URL_PATH']]){
      for(const operation of [url=>fs.readFileSync(url),url=>fs.writeFileSync(url,'bad'),url=>fs.statSync(url),url=>fs.createReadStream(url),url=>fs.createWriteStream(url),url=>fs.readFile(url,()=>{})]){
        try{operation(new URL(href));throw new Error('accepted URL');}catch(error){a.equal(error.code,code);}
      }
      try{await fs.promises.readFile(new URL(href));throw new Error('accepted promise URL');}catch(error){a.equal(error.code,code);}
    }
    const local=new URL('file://localhost/work/file?ignored#ignored');console.log(fs.readFileSync(local,'utf8'));
    for(const value of [{href:'file:///work/file'},{toJSON(){throw new Error('path coerced')}},new URL('file:///work/%00file')]){
      try{fs.readFileSync(value);throw new Error('accepted invalid path');}catch(error){if(error.message==='accepted invalid path'||error.message==='path coerced')throw error;}
    }
    fs.mkdirSync('/work/file:');fs.writeFileSync('file:///literal','literal');console.log(fs.readFileSync('file:///literal','utf8'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'safe\nliteral\n');
});
