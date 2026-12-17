import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';

const encoder = new TextEncoder();
test('bundled unrtf keeps alignment and scripts through pipelines and command substitution', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(agentCommands());
  t.after(() => shell.dispose());
  const input = encoder.encode(String.raw`{\rtf1\qc A{\super 2}B{\sub 3}C}`);
  await writeFuseFile(fs,'/input.rtf',input);
  for (const [profile,body] of [
    ['standards-strict','<p style="text-align:center">A<sup>2</sup>B<sub>3</sub>C</p>'],
    ['gnu-0.21.10','<center>A<sup>2</sup>B<sub>3</sub>C</center>'],
  ]) {
    const command = `unrtf --profile=${profile} --quiet --html`;
    const pipeline = await shell.exec(`cat /input.rtf | ${command} > /output; cat /output`);
    assert.equal(pipeline.exitCode,0);
    assert.equal(pipeline.stderr,'');
    assert.ok(pipeline.stdout.includes(body!),pipeline.stdout);
    const substitution = await shell.exec(`printf '%s' "$(${command} /input.rtf)"`);
    assert.equal(substitution.exitCode,0);
    assert.equal(substitution.stderr,'');
    assert.equal(substitution.stdout,pipeline.stdout.trimEnd());
  }
  assert.deepEqual(await readFuseFile(fs,'/input.rtf'),input);
  await writeFuseFile(fs,'/merged.rtf',encoder.encode(String.raw`{\rtf1\trowd\clmgf A\cell\row}`));
  for (const profile of ['standards-strict','gnu-0.21.10']) {
    const result = await shell.exec(`unrtf --profile=${profile} --html /merged.rtf`);
    assert.equal(result.exitCode,1);
    assert.ok(result.stderr.includes('E_PARSE'));
  }
});
