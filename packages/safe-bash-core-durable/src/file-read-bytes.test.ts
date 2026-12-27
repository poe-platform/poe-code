import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import { FileRead } from './file-read.js';

for (const kind of ['plain', 'buffer', 'foreign'] as const) test(`file reads own accepted bytes, kind=${kind}`, async () => {
  const bytes: Uint8Array = kind === 'buffer' ? Buffer.from([1, 255])
    : kind === 'foreign' ? runInNewContext('Uint8Array.of(1, 255)') : Uint8Array.of(1, 255);
  const read = new FileRead({ id: 'read', position: '0', size: 2 }, () => bytes, () => {});
  await read.finished;
  assert.equal(read.failure, undefined);
  bytes.fill(9);
  assert.deepEqual(Array.from(read.result!), [1, 255]);
});

for (const size of [1, 2]) test(`file read admission uses the actual view size and contents, size=${size}`, async () => {
  const bytes = Uint8Array.of(1, 255);
  let inspected = false;
  Object.defineProperties(bytes, {
    length: { get: () => { inspected = true; return 0; } },
    byteLength: { get: () => { inspected = true; return 0; } },
    slice: { value: () => { inspected = true; return Uint8Array.of(99); } },
    [Symbol.iterator]: { value: function* () { inspected = true; yield 99; } },
  });
  const read = new FileRead({ id: 'read', position: '0', size }, () => bytes, () => {});
  await read.finished;
  if (size === 1) {
    assert.equal((read.failure?.reason as { code?: string })?.code, 'EIO');
    assert.equal(read.result, undefined);
  } else {
    assert.equal(read.failure, undefined);
    assert.deepEqual(Array.from(read.result!), [1, 255]);
  }
  assert.equal(inspected, false);
});

test('reconciled Buffer bytes survive reuse before the completion boundary', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), bytes = Buffer.from('held\n');
  const source = 'read value </input';
  let recoveries = 0;
  try {
    await writeFuseFile(fs, '/input', new Uint8Array());
    const original = new DurableExecution(source, { fs, commands });
    while ((await original.step()).kind !== 'before-file-read') {}
    const checkpoint = original.snapshot(), state = JSON.parse(checkpoint);
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    fs.read = async () => { throw new Error('Reconciled read must not run again'); };
    let restored = DurableExecution.restore(source, checkpoint, {
      fs, commands, files: original.files, fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings,
      fileReadRecoveries: new Map([[state.descriptions[id].read.id, () => { recoveries++; return bytes; }]]),
    });
    assert.equal((await restored.step()).kind, 'file-read-started');
    await new Promise<void>(resolve => setImmediate(resolve));
    bytes[0] = 120;
    for (let count = 0; count < 50 && restored.executionState !== 'finished'; count++) {
      await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
    }
    assert.equal(restored.executionState, 'finished');
    assert.equal(JSON.parse(restored.snapshot()).variables.value, 'held');
    assert.equal(recoveries, 1);
    assert.equal(restored.files.size, 0);
  } finally { await fs.destroy(); }
});
