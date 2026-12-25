import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    await mkdirFusePath(fs, '/work');
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/work', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'passed\n');
    assert.equal(stderr, '');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/link')), 'data');
  } finally { await fs.destroy(); }
}

test('symlinkSync preserves relative target text and exposes the link through filesystem APIs', async () => {
  await run(`
    import {symlinkSync} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    fs.mkdirSync('nested');fs.writeFileSync('nested/data.bin','data');
    a.equal(symlinkSync('nested/data.bin','link'),undefined);
    a.equal(fs.readlinkSync('link'),'nested/data.bin');
    a.equal(fs.lstatSync('link').isSymbolicLink(),true);
    a.equal(fs.statSync('link').isFile(),true);
    a.equal(fs.realpathSync('link'),fs.realpathSync('nested/data.bin'));
    symlinkSync('../nested/./data.bin','nested/relative','file');
    a.equal(fs.readlinkSync('nested/relative'),'../nested/./data.bin');
    a.equal(fs.readFileSync('nested/relative','utf8'),'data');
    symlinkSync('absent','dangling');a.equal(fs.readlinkSync('dangling'),'absent');
    a.equal(fs.lstatSync('dangling').isSymbolicLink(),true);
    a.throws(()=>fs.statSync('dangling'),{code:'ENOENT'});
    symlinkSync('nested','directory','dir');a.equal(fs.statSync('directory').isDirectory(),true);
    a.throws(()=>symlinkSync('other','link'),{code:'EEXIST'});
    a.equal(fs.readlinkSync('link'),'nested/data.bin');
    console.log('passed');
  `);
});

test('symlink callbacks capture paths and complete asynchronously exactly once', async () => {
  await run(`
    import {symlink} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('file','data');
    const target=Buffer.from('file'),path=Buffer.from('link');
    let synchronous=true,calls=0;
    const done=new Promise(resolve=>{
      a.equal(symlink(target,path,(...args)=>{
        calls++;a.equal(synchronous,false);a.deepEqual(args,[null]);
        a.equal(fs.readlinkSync('link'),'file');resolve();
      }),undefined);
    });
    target.fill(120);path.fill(120);synchronous=false;await done;
    await new Promise(resolve=>symlink('file','typed','file',error=>{a.equal(error,null);resolve();}));
    a.equal(fs.readFileSync('typed','utf8'),'data');
    let failedCalls=0;
    for(const [path,code] of [['link','EEXIST'],['missing/link','ENOENT']]) {
      let synchronous=true;
      const done=new Promise(resolve=>symlink('file',path,(...args)=>{
        failedCalls++;a.equal(synchronous,false);a.equal(args.length,1);a.equal(args[0].code,code);resolve();
      }));
      synchronous=false;await done;
    }
    a.throws(()=>symlink('file','invalid',null),{name:'TypeError'});
    a.equal(fs.existsSync('invalid'),false);a.equal(calls,1);a.equal(failedCalls,2);
    console.log('passed');
  `);
});

test('promise symlinks resolve without a value and reject filesystem errors', async () => {
  await run(`
    import {symlink} from 'node:fs/promises';
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('file','data');
    a.equal(await symlink(Buffer.from('file'),new URL('file:///work/link')),undefined);
    a.equal(await fs.promises.symlink('file','second','file'),undefined);
    a.equal(fs.readlinkSync('link'),'file');a.equal(fs.readFileSync('second','utf8'),'data');
    await a.rejects(symlink('other','link'),{code:'EEXIST'});
    await a.rejects(symlink('file','missing/link'),{code:'ENOENT'});
    a.equal(fs.readlinkSync('link'),'file');
    console.log('passed');
  `);
});
