import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem, openFuseFile, writeFuseFile, statFusePath, type FuseDescriptorSource } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('stdin accepts an owned filesystem handle and retains shared input across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('first\nsecond\n'));
  const stdin = { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) };
  let releases = 0; const release = stdin.file.release; stdin.file.release = async () => { releases++; await release(); };
  const source = 'exec 3<&0; read -u3 first; exec 0<&-; read -u3 second; exec 3<&-';
  const commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, stdin });
  try {
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.variables.first, 'first'); assert.equal(saved.variables.second, 'second');
    assert.equal(saved.inputBytes, 13);
  } finally { await fs.destroy(); }
});

test('restoration ignores replacement stdin handles without acquiring or releasing them', async () => {
  const fs = createMemoryFuseFileSystem(), otherFs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('saved\n'));
  await writeFuseFile(otherFs, '/replacement', new TextEncoder().encode('unused\n'));
  const stdin = { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) };
  const replacement = { fs: otherFs, file: await openFuseFile(otherFs, '/replacement', { flag: 'r' }) };
  const source = 'read value', execution = new DurableExecution(source, { fs, commands, stdin });
  try {
    await execution.step();
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, stdin: replacement });
    assert.equal(execution.files.size, 1); await restored.run(); assert.equal(JSON.parse(restored.snapshot()).variables.value, 'saved');
    const separate = new DurableExecution('read value', { fs: otherFs, commands, stdin: replacement });
    await separate.run(); assert.equal(JSON.parse(separate.snapshot()).variables.value, 'unused');
  } finally { await fs.destroy(); await otherFs.destroy(); }
});

test('stdin binding ownership starts after validation and prevents duplicate or released reuse', async () => {
  const fs = createMemoryFuseFileSystem(), otherFs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new Uint8Array());
  const stdin = { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) };
  try {
    assert.throws(() => new DurableExecution('if', { fs, commands, stdin }), /syntax|expected|unterminated/i);
    assert.throws(() => new DurableExecution(':', { fs, commands, stdin, limits: { maxInputBytes: -1 } }), /Invalid/);
    assert.throws(() => new DurableExecution(':', { fs: otherFs, commands, stdin }), /Invalid shell input binding/);
    assert.throws(() => new DurableExecution(':', { fs, commands, stdin, files: new Map([['duplicate', stdin]]) }), /already owned/);
    const execution = new DurableExecution(':', { fs, commands, stdin });
    assert.throws(() => new DurableExecution(':', { fs, commands, stdin }), /already owned/);
    await execution.run(); assert.equal(execution.files.size, 0);
    assert.throws(() => new DurableExecution(':', { fs, commands, stdin }), /released/);
  } finally { await fs.destroy(); await otherFs.destroy(); }
});

test('live stdin feeds bounded streaming pipelines with a shared byte budget', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', Uint8Array.of(255, 0));
  const stdin = { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) };
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'copy | copy'; let execution = new DurableExecution(source, { fs, commands, stdin, limits: { maxPipelineBytes: 1, maxInputBytes: 4 } });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.equal(execution.files.size, 0);
    assert.deepEqual(execution.result.stdout, Uint8Array.of(255, 0)); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 4);
  } finally { await fs.destroy(); }
});

for (const monitor of [false, true]) test('live stdin inheritance follows the saved job-control mode: ' + monitor, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('value\n'));
  const stdin = { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) };
  const rows: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = (monitor ? 'set -m; ' : '') + '{ read child; record child "$child" "$?"; } & wait; read parent; record parent "$parent" "$?"';
  let execution = new DurableExecution(source, { fs, commands, stdin });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.files.size, 0);
    assert.deepEqual(rows, monitor ? [['child', 'value', '0'], ['parent', '', '1']] : [['child', '', '1'], ['parent', 'value', '0']]);
  } finally { await fs.destroy(); }
});

test('live stdin uses device readiness without reading and retains a completed response', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let probes = 0, reads = 0, releases = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr, probeRead: async () => { probes++; return 'blocked'; },
      read: async () => { reads++; return new TextEncoder().encode('first\nsecond\n'); },
      release: async () => { releases++; },
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const stdin = { fs, file: await openFuseFile(fs, '/dev/fd/7', { flag: 'r' }) };
  const rows: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'read -t0; record "$?"; read x; read -t0; record "$?" "$x"; read y; record "$y"';
  let execution = new DurableExecution(source, { fs, commands, stdin });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(releases, 1); assert.equal(reads, 1); assert.equal(probes, 1);
    assert.deepEqual(rows, [['1'], ['0', 'first'], ['second']]);
  } finally { await fs.destroy(); }
});
