import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs: FuseFileSystem, source: string, options?: NodeCommandsOptions, signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('readdirSync exposes real Dirents without following final symlinks', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/project/sub', { recursive: true });
    await writeFuseFile(fs, '/project/café.ts', new Uint8Array());
    await symlinkFusePath(fs, 'sub', '/project/link');
    await symlinkFusePath(fs, 'absent', '/project/broken');
    const result = await run(fs, `
      import {readdirSync,Dirent} from 'node:fs';
      const entries=readdirSync('/project',{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name));
      console.log(JSON.stringify(entries.map(x=>[x.name,x instanceof Dirent,x.isFile(),x.isDirectory(),x.isSymbolicLink(),x.isBlockDevice(),x.isCharacterDevice(),x.isFIFO(),x.isSocket(),x.parentPath,x.path])));
      console.log(readdirSync('/project').sort().join(','));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    const lines = result.stdout.trim().split('\n');
    assert.deepEqual(JSON.parse(lines[0]!), [
      ['broken',true,false,false,true,false,false,false,false,'/project','/project'],
      ['café.ts',true,true,false,false,false,false,false,false,'/project','/project'],
      ['link',true,false,false,true,false,false,false,false,'/project','/project'],
      ['sub',true,false,true,false,false,false,false,false,'/project','/project'],
    ]);
    assert.equal(lines[1], 'broken,café.ts,link,sub');
  } finally { await fs.destroy(); }
});

test('readdirSync buffer encoding preserves invalid UTF-8 names and encoded Dirent names', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'readdir') return async (...args: Parameters<FuseFileSystem['readdir']>) => {
      const page = await target.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Uint8Array.of(255,97) })) };
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(memory, '/entry', new Uint8Array());
    const result = await run(fs, `
      const fs=require('fs');
      console.log(fs.readdirSync('/','buffer')[0].toString('hex'));
      const entry=fs.readdirSync('/',{encoding:'buffer',withFileTypes:true})[0];
      console.log(Buffer.isBuffer(entry.name),entry.name.toString('hex'),entry.isFile());
      console.log(fs.readdirSync('/','hex')[0]);
      console.log(fs.readdirSync('/')[0]);
      for(const encoding of ['',null,false,0]) if(fs.readdirSync('/',{encoding})[0] !== '�a') throw new Error('default encoding mismatch');
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'ff61\ntrue ff61 true\nff61\n�a\n');
  } finally { await fs.destroy(); }
});

test('readdirSync preserves physical dotdot traversal and reports actual path failures', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/deep/sub', { recursive: true });
    await writeFuseFile(fs, '/deep/file', new Uint8Array());
    await symlinkFusePath(fs, '/deep/sub', '/alias');
    const result = await run(fs, `
      const fs=require('fs');
      console.log(fs.readdirSync('/alias/..').sort().join(','));
      for(const path of ['/absent/../deep','/deep/file','']) {
        try{fs.readdirSync(path);throw new Error('invalid path accepted');}catch(error){console.log(error.code);}
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'file,sub\nENOENT\nENOTDIR\nENOENT\n');
  } finally { await fs.destroy(); }
});

test('directory limits remain fatal when caught and close the retained directory handle', async () => {
  const memory = createMemoryFuseFileSystem();
  let opened = 0, released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'opendir') return async (...args: Parameters<FuseFileSystem['opendir']>) => { const handle = await target.opendir(...args); opened++; return handle; };
    if (key === 'releasedir') return async (...args: Parameters<FuseFileSystem['releasedir']>) => { released++; return target.releasedir(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(memory, '/entry', new Uint8Array());
    const result = await run(fs, `try{require('fs').readdirSync('/');}catch{}`, { limits: { fileBytes: 8 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /directory limit exceeded/);
    assert.equal(opened, 1);
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('unsupported directory options fail before filesystem access', async () => {
  const memory = createMemoryFuseFileSystem();
  let opened = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'opendir') return async (...args: Parameters<FuseFileSystem['opendir']>) => { opened++; return target.opendir(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    const result = await run(fs, `
      for(const options of [{recursive:true},{encoding:'bogus'},{unknown:true},42]){
        let failed=false;try{require('fs').readdirSync('/',options);}catch{failed=true;}
        if(!failed)throw new Error('unsupported options accepted');
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(opened, 0);
  } finally { await memory.destroy(); }
});

test('readdirSync consumes bounded provider pages and releases the directory after success', async () => {
  const memory = createMemoryFuseFileSystem();
  let pages = 0, released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'readdir') return async (...args: Parameters<FuseFileSystem['readdir']>) => { pages++; assert.ok(args[3] <= 128); return target.readdir(...args); };
    if (key === 'releasedir') return async (...args: Parameters<FuseFileSystem['releasedir']>) => { released++; return target.releasedir(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    for (let i = 0; i < 300; i++) await writeFuseFile(memory, '/file-' + i, new Uint8Array());
    const result = await run(fs, `const names=require('fs').readdirSync('/');console.log(names.length,new Set(names).size,names.includes('file-299'));`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '300 300 true\n');
    assert.equal(pages, 3);
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('cancellation while reading a directory preserves the caller reason and closes the handle', async () => {
  const memory = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('cancelled directory read');
  let released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'readdir') return async (...args: Parameters<FuseFileSystem['readdir']>) => { const page = await target.readdir(...args); controller.abort(reason); return page; };
    if (key === 'releasedir') return async (...args: Parameters<FuseFileSystem['releasedir']>) => { released++; return target.releasedir(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await assert.rejects(run(fs, `require('fs').readdirSync('/')`, undefined, controller.signal), error => error === reason);
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});
