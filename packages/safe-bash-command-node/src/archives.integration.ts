import assert from 'node:assert/strict';
import { builtinModules, createRequire } from 'node:module';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { createNodeCommand } from './index.js';

// Resolve the actual dependency used by the qualified ExcelJS writer.
const require = createRequire(import.meta.url);
const entry = createRequire(require.resolve('exceljs')).resolve('archiver');
const { outputFiles } = await build({
  stdin: { contents: `module.exports=require(${JSON.stringify(entry)})`, resolveDir: dirname(entry) },
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
  external: [...builtinModules, 'node:*'],
});

test('ExcelJS archive dependency accepts precomputed virtual file metadata', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/input.txt', new TextEncoder().encode('café 😀'));
    const result = await createNodeCommand({
      libraries: [{ archiver: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const fs=require('fs'),archive=require('archiver')('zip',{zlib:{level:9}});
        const completed=require('stream/promises').pipeline(archive,fs.createWriteStream('/archive.zip'));
        archive.file('/input.txt',{name:'日本語.txt',stats:fs.statSync('/input.txt')});
        await archive.finalize();await completed;
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/archive.zip'));
    assert.equal(new TextDecoder().decode(entries.get('日本語.txt')), 'café 😀');
  } finally { await fs.destroy(); }
});

test('ExcelJS archive dependency recursively walks virtual directories without following symlinks', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await mkdirFusePath(fs, '/input/nested/empty', { recursive: true });
    await writeFuseFile(fs, '/input/nested/日本語.txt', new TextEncoder().encode('café 😀'));
    await writeFuseFile(fs, '/input/.hidden', Uint8Array.of(0,255,42));
    await symlinkFusePath(fs, 'nested/日本語.txt', '/input/file-link');
    await symlinkFusePath(fs, '../absent', '/input/dangling');
    await symlinkFusePath(fs, '..', '/input/nested/parent');
    const result = await createNodeCommand({
      limits: { operations: 10000 },
      libraries: [{ archiver: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const fs=require('fs'),archive=require('archiver')('zip',{zlib:{level:9}});
        const completed=require('stream/promises').pipeline(archive,fs.createWriteStream('/archive.zip'));
        archive.directory('/input',false);
        await archive.finalize();await completed;
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/archive.zip'));
    assert.equal(new TextDecoder().decode(entries.get('nested/日本語.txt')), 'café 😀');
    assert.deepEqual(entries.get('.hidden'), Uint8Array.of(0,255,42));
    assert.ok(entries.has('nested/empty/'));
    for (const [name,target] of [['file-link','nested/日本語.txt'],['dangling','../absent'],['nested/parent','..']]) {
      assert.equal(new TextDecoder().decode(entries.get(name!)), target);
    }
    assert.equal(entries.size, 7);
  } finally { await fs.destroy(); }
});

for(const delivery of ['events','iterator']) {
test('ExcelJS unzip dependency reads streamed ZIP descriptors across seven-byte file chunks through '+delivery,async()=>{
  const unzipEntry=createRequire(require.resolve('exceljs')).resolve('unzipper');
  const {outputFiles:unzipFiles}=await build({
    stdin:{contents:`module.exports=require(${JSON.stringify(unzipEntry)})`,resolveDir:dirname(unzipEntry)},
    bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,external:[...builtinModules,'node:*'],
  });
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand({limits:{operations:10000},libraries:[{
      archiver:async()=>({source:outputFiles[0]!.text,names:[]}),unzipper:async()=>({source:unzipFiles[0]!.text,names:[]}),
    }]}).execute({
      command:'node',args:['--input-type=module','-e',`
        const fs=require('fs'),{Readable}=require('stream'),{pipeline}=require('stream/promises');
        const archive=require('archiver')('zip',{zlib:{level:9}});
        const complete=pipeline(archive,fs.createWriteStream('/archive.zip'));
        archive.append(Readable.from([Buffer.from('café '),Buffer.from('😀')]),{name:'日本語.txt'});
        archive.append(Readable.from([Buffer.from([0,255,42]),Buffer.from([1,2,3])]),{name:'bytes.bin'});
        await archive.finalize();await complete;
        const parser=require('unzipper').Parse({forceStream:${delivery === 'iterator'}});
        const output={};let descriptors=0;
        if(${JSON.stringify(delivery)}==='iterator') {
          const read=pipeline(fs.createReadStream('/archive.zip',{highWaterMark:7}),parser);
          for await(const entry of parser) {
            if(entry.vars.flags&8)descriptors++;
            output[entry.path]=(await entry.buffer()).toString('hex');
          }
          await read;
        } else {
          const entries=[];
          const read=new Promise((resolve,reject)=>{parser.on('close',resolve);parser.on('error',reject);});
          parser.on('entry',entry=>{
            if(entry.vars.flags&8)descriptors++;
            entries.push(entry.buffer().then(bytes=>{output[entry.path]=bytes.toString('hex');}));
          });
          fs.createReadStream('/archive.zip',{highWaterMark:7}).pipe(parser);
          await read;await Promise.all(entries);
        }
        if(descriptors!==2)throw new Error('ZIP descriptors were not exercised');
        console.log(JSON.stringify(output));
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    const actual=JSON.parse(stdout),expected=readZipArchiveEntries(await readFuseFile(fs,'/archive.zip'));
    assert.deepEqual(Object.keys(actual).sort(),[...expected.keys()].sort());
    for(const [name,bytes]of expected)assert.equal(actual[name],Buffer.from(bytes).toString('hex'));
  } finally {await fs.destroy();}
});
}
