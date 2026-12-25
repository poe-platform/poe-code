import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'passed\n');
    assert.equal(stderr, '');
  } finally { await fs.destroy(); }
}

test('linkSync shares inode identity and data and preserves the surviving name after unlink', async () => {
  await run(`
    import {linkSync} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('/a.txt','old');
    a.equal(linkSync('a.txt','hard'),undefined);
    fs.writeFileSync('/hard','new');
    a.equal(fs.readFileSync('/a.txt','utf8'),'new');
    const original=fs.statSync('/a.txt'),linked=fs.statSync('/hard');
    a.equal(typeof original.ino,'number');a.equal(original.ino,linked.ino);
    a.equal(original.nlink,2);a.equal(linked.nlink,2);
    a.equal(fs.statSync('/hard',{bigint:true}).ino,BigInt(original.ino));
    a.equal(fs.statSync('/hard',{bigint:true}).nlink,2n);
    fs.unlinkSync('/a.txt');
    a.equal(fs.existsSync('/a.txt'),false);a.equal(fs.statSync('/hard').nlink,1);
    a.equal(fs.statSync('/hard').ino,original.ino);
    fs.appendFileSync('/hard','!');a.equal(fs.readFileSync('/hard','utf8'),'new!');
    console.log('passed');
  `);
});

test('link callbacks capture paths and complete asynchronously exactly once', async () => {
  await run(`
    import {link} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('/file','data');
    const source=Buffer.from('/file'),destination=Buffer.from('/hard');
    let synchronous=true,calls=0;
    const done=new Promise(resolve=>{
      a.equal(link(source,destination,(...args)=>{
        calls++;a.equal(synchronous,false);a.deepEqual(args,[null]);
        a.equal(fs.readFileSync('/hard','utf8'),'data');resolve();
      }),undefined);
    });
    source.fill(120);destination.fill(120);synchronous=false;await done;
    let failedCalls=0;
    for(const [source,destination,code] of [['/missing','/absent','ENOENT'],['/file','/hard','EEXIST']]) {
      let synchronous=true;
      const done=new Promise(resolve=>link(source,destination,(...args)=>{
        failedCalls++;a.equal(synchronous,false);a.equal(args.length,1);a.equal(args[0].code,code);resolve();
      }));
      synchronous=false;await done;
    }
    a.throws(()=>link('/file','/invalid',null),{name:'TypeError'});
    a.equal(fs.existsSync('/invalid'),false);a.equal(fs.existsSync('/absent'),false);
    a.equal(fs.statSync('/file').nlink,2);a.equal(calls,1);a.equal(failedCalls,2);
    console.log('passed');
  `);
});

test('promise links resolve without a value and reject filesystem errors without changing links', async () => {
  await run(`
    import {link} from 'node:fs/promises';
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('/file','data');
    a.equal(await link(new URL('file:///file'),new URL('file:///hard')),undefined);
    a.equal(await fs.promises.link('/hard','/third'),undefined);
    a.equal(fs.statSync('/file').nlink,3);
    for(const path of ['/hard','/third'])a.equal(fs.statSync(path).ino,fs.statSync('/file').ino);
    await a.rejects(link('/missing','/absent'),{code:'ENOENT'});
    await a.rejects(link('/file','/hard'),{code:'EEXIST'});
    a.throws(()=>fs.linkSync('/file','/missing/child'),{code:'ENOENT'});
    fs.mkdirSync('/directory');a.throws(()=>fs.linkSync('/directory','/dir-link'),{code:'EPERM'});
    a.equal(fs.existsSync('/dir-link'),false);a.equal(fs.statSync('/file').nlink,3);
    console.log('passed');
  `);
});
