import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

test('every budget accepts Infinity and rejects invalid finite values', () => {
  for (const name of ['maxEntries','maxBytes','maxDepth','maxHttpRequests','maxHttpBytes'] as const) {
    assert.doesNotThrow(()=>createGitCommand({limits:{[name]:Infinity}}));
    for (const value of [0,-1,NaN,-Infinity,1.5,Number.MAX_SAFE_INTEGER+1]) {
      assert.throws(()=>createGitCommand({limits:{[name]:value}}));
    }
  }
});

test('default budgets accept files larger than an individual bounded FUSE read', async () => {
  const fs=createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo',{recursive:true});
  await writeFuseFile(fs, '/repo/large',new Uint8Array(131073));
  const read=fs.read;
  const sizes: number[] = [];
  fs.read=async (ino,fh,offset,size,options)=>{
    assert.ok(size <= 65536);
    sizes.push(size);
    return read(ino,fh,offset,size,options);
  };
  const result=await runner(fs)(['init','-b','main']);
  assert.equal(result.exitCode,0,result.stderr);
  const added=await runner(fs)(['add','large']);
  assert.equal(added.exitCode,0,added.stderr);
  assert.ok(sizes.length >= 3);
  assert.equal((await readFuseFile(fs, '/repo/large')).length,131073);
});

test('finite output and depth budgets still leave the filesystem unchanged', async () => {
  for (const limits of [{maxBytes:16},{maxEntries:1},{maxDepth:1}]) {
    const fs=createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo',{recursive:true});
    if ('maxDepth' in limits) await mkdirFusePath(fs, '/repo/deep',{recursive:true});
    const result=await runner(fs,createGitCommand({limits}))(['init']);
    assert.equal(result.exitCode,128,result.stderr);
    assert.ok(result.stderr.includes('limit'),result.stderr);
    await assert.rejects(statFusePath(fs, '/repo/.git'));
  }
});
