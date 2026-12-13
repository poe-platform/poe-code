import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { runMutations, configMutation, fileMutation } from '../dist/index.js';
import { createMockFs } from '../dist/testing.js';

test('Rust config mutations borrow the native core through updates, backups and permissions', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/home/test', { recursive: true });
  await runMutations([
    fileMutation.ensureDirectory({path:'~/config'}),
    configMutation.merge({target:'~/config/agent.json',value:{enabled:true}}),
    fileMutation.backup({target:'~/config/agent.json',once:true}),
    configMutation.transform({target:'~/config/agent.json',transform:doc=>({content:{...doc,enabled:false},changed:true})}),
    fileMutation.restoreBackup({target:'~/config/agent.json'}),
    fileMutation.chmod({target:'~/config/agent.json',mode:0o600})
  ], {fs, homeDir:'/home/test'});
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs,'/home/test/config/agent.json'))),{enabled:true});
  assert.equal((await statFusePath(fs,'/home/test/config/agent.json')).mode & 0o7777,0o600);
  assert.deepEqual((await readFuseDirectory(fs,'/home/test/config')).map(e=>new TextDecoder().decode(e.name)),['agent.json']);
});

test('native config write failure preserves original content and releases its scratch', async t => {
  const fs=createMemoryFuseFileSystem();t.after(()=>fs.destroy());
  await mkdirFusePath(fs,'/home/test',{recursive:true});
  await writeFuseFile(fs,'/home/test/config.json',new TextEncoder().encode('{"keep":true}'));
  const failure=new Error('native write failed'),write=fs.write;
  fs.write=async(...args)=>{await write(...args);throw failure;};
  await assert.rejects(runMutations([configMutation.merge({target:'~/config.json',value:{other:true}})],{fs,homeDir:'/home/test'}),error=>error===failure);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/home/test/config.json')),'{"keep":true}');
  assert.deepEqual((await readFuseDirectory(fs,'/home/test')).map(e=>new TextDecoder().decode(e.name)),['config.json']);
});

test('testing factory returns owned native memory storage', async t => {
  const fs=await createMockFs({'~/config.json':'{}'});t.after(()=>fs.destroy());
  assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/home/test/config.json')),'{}');
  assert.equal('readFile' in fs,false);
});
