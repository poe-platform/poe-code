import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { evalSyncUnrtf } from '../../src/commands/unrtf/index.js';

const input = new TextEncoder().encode(String.raw`{\rtf1{\info{\title Report}}A{\pict\pngblip 89504e47}B}`);

test('picture export defers synchronous evaluation to the filesystem-capable command', () => {
  const suppressed = evalSyncUnrtf(input,['--text','--nopict']);
  assert.ok(suppressed?.includes('Report'));
  assert.ok(suppressed);
  assert.ok(suppressed.endsWith('AB'));
  assert.equal(evalSyncUnrtf(input,['--text']),undefined);
  assert.equal(evalSyncUnrtf(input,['--text','-n']),suppressed);
});

test('bundled unrtf exports pictures and metadata through pipelines and command substitution', async t => {
  for (const command of [
    'unrtf --html /input.rtf',
    'cat /input.rtf | unrtf --html',
    'printf "%s" "$(unrtf --html /input.rtf)"',
  ]) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({fs}).use(agentCommands());
    t.after(() => shell.dispose());
    await writeFuseFile(fs,'/input.rtf',input);
    const result = await shell.exec(command);
    assert.equal(result.exitCode,0,result.stderr); assert.equal(result.stderr,'');
    assert.ok(result.stdout.includes('Report'));
    assert.ok(result.stdout.includes('<img src="pict001.png">'));
    assert.deepEqual(await readFuseFile(fs,'/pict001.png'),Uint8Array.of(137,80,78,71));
    assert.deepEqual(await readFuseFile(fs,'/input.rtf'),input);
  }
});
