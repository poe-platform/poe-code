import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem, statFusePath, type FuseDescriptorSource, type FuseReadiness } from '@poe-code/safe-fs/core';
import { FsError, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const readiness of ['ready', 'blocked', 'unknown'] as const) test('read polls retain the supplied device readiness without consuming input: ' + readiness, async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const attr = await statFusePath(backing, '/dev/null');
  let probes = 0, reads = 0, releases = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      probeRead: async () => { probes++; return readiness; },
      read: async () => { reads++; return new TextEncoder().encode('unread\n'); },
      release: async () => { releases++; },
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=old; { read -t0 -u3 x; record "$?" "$x"; } 3</dev/fd/7';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[readiness === 'ready' ? '0' : '1', 'old']]);
    assert.equal(probes, 1); assert.equal(reads, 0); assert.equal(releases, 1); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

test('read polls use shared read-ahead before consulting a device again', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const attr = await statFusePath(backing, '/dev/null');
  let probes = 0, reads = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      probeRead: async (): Promise<FuseReadiness> => { probes++; return 'blocked'; },
      read: async () => { reads++; return new TextEncoder().encode('a\nb\n'); },
      release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ read -u3 a; read -t0 -u3 b; record "$?" "$a" "$b"; read -u3 b; read -t0 -u3 c; record "$?" "$b" "$c"; } 3</dev/fd/7';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0', 'a', ''], ['1', 'b', '']]);
    assert.equal(probes, 1); assert.equal(reads, 1); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 4);
  } finally { await fs.destroy(); }
});

for (const unsupported of ['absent', 'ENOTSUP'] as const) for (const regular of [false, true]) test('missing readiness falls back only for regular files: ' + unsupported + '/' + regular, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry();
  await writeFuseFile(fs, '/file', new Uint8Array());
  if (unsupported === 'absent') delete fs.probeRead;
  else fs.probeRead = async () => { throw new FsError('ENOTSUP'); };
  const source = 'read -t0 <' + (regular ? '/file' : '/dev/null');
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, regular ? 0 : 1);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const readiness of ['blocked', 'unknown'] as const) test('an explicit readiness result is respected for regular files: ' + readiness, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/file', new TextEncoder().encode('unread'));
  let calls = 0; fs.probeRead = async () => { calls++; return readiness; };
  const source = 'read -t0 </file';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

for (const failure of ['invalid', 'EIO', 'abort'] as const) test('failed readiness observations stop execution without a false result: ' + failure, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  await writeFuseFile(fs, '/file', new Uint8Array());
  const reason = new Error('cancel observation'); let calls = 0;
  fs.probeRead = async (_ino, _fh, options) => {
    calls++; assert.ok(options?.signal instanceof AbortSignal);
    if (failure === 'abort') { controller.abort(reason); throw reason; }
    if (failure === 'EIO') throw new FsError('EIO');
    return 'invalid' as FuseReadiness;
  };
  const execution = new DurableExecution('read -t0 </file', { fs, commands, signal: controller.signal });
  try {
    await assert.rejects(execution.run(), failure === 'abort' ? error => error === reason : { code: 'EIO' });
    assert.equal(calls, 1); assert.equal(execution.executionState, 'failed'); assert.throws(() => execution.snapshot(), /failed/);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
