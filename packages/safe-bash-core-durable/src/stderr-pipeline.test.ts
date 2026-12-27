import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('stderr pipelines merge after explicit stage redirects and retain binary order across restore', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { producers++; await context.stdout.write(Uint8Array.of(0, 255)); await context.stderr.write(Uint8Array.of(13)); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { consumers++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, number[], string | null][] = [
    ['produce |& copy', [0, 255, 13], null],
    ['produce 2>/err |& copy', [0, 255, 13], '/err'],
    ['produce >/out |& copy', [], '/out'],
    ['produce 2>&- |& copy', [0, 255, 13], null],
    ['produce |\\\n& copy', [0, 255, 13], null],
  ];
  try {
    for (const [source, expected, file] of fixtures) {
      producers = 0; consumers = 0;
      let execution = new DurableExecution(source, { commands, fs });
      let merges = 0;
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (event.kind === 'before-redirection' && event.fd === 2 && event.target === '1') {
          merges++; assert.equal(producers, 0); assert.equal(event.offset, 0);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(merges, 1);
      assert.equal(producers, 1); assert.equal(consumers, 1);
      assert.deepEqual([...execution.result.stdout], expected, source); assert.equal(execution.result.stderr.length, 0);
      if (file) assert.deepEqual([...await readFuseFile(fs, file)], file === '/out' ? [0, 255, 13] : []);
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test('function-body redirects can override a stderr pipeline and nested pipelines keep their statuses', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 7 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'f(){ produce; } 2>/err; f |& copy; record "$?"; set -o pipefail; { produce; } |& copy |& copy; record "$?"; ! produce |& copy; record "$?"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'out0\nouterr7\nouterr0\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/err')), 'err');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a failed implicit stderr duplication skips its command and contributes to pipefail', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: () => { producers++; return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { consumers++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'set -o pipefail; produce 1>&- |& copy';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(producers, 0); assert.equal(consumers, 1); assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '1: Bad file descriptor\n');
  } finally { await fs.destroy(); }
});

test('live pause before stderr merging precedes producer effects and retains pipeline ceilings', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { producers++; await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce |& copy';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxPipelineBytes: 6, maxOutputBytes: 12, maxCommands: 3 } });
    const running = execution.run({ onBoundary: event => { if (event.kind === 'before-redirection') { reached.resolve(); return 'pause'; } } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause(); const checkpoint = execution.snapshot();
    assert.equal(producers, 0); assert.equal((JSON.parse(checkpoint) as Snapshot).fds['2'], 'stderr');
    const old = JSON.parse(checkpoint); old.version = 37;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    controller.abort(); await stopped;
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxPipelineBytes: 1000, maxOutputBytes: 1000, maxCommands: 1000 } });
    await resumed.run();
    assert.equal(producers, 1); assert.equal(new TextDecoder().decode(resumed.result.stdout), 'outerr');
    const state = JSON.parse(resumed.snapshot()) as Snapshot;
    assert.equal(state.limits.maxPipelineBytes, 6); assert.equal(state.limits.maxOutputBytes, 12); assert.equal(state.limits.maxCommands, 3);
    assert.equal(state.inputBytes, 6); assert.equal(state.outputBytes, 12);
    assert.deepEqual(Object.keys(state.descriptions).sort(), ['stderr', 'stdin', 'stdout']);
  } finally { controller.abort(); await fs.destroy(); }
});

test('stderr bytes consume the same bounded pipeline buffer as stdout', async () => {
  const fs = createMemoryFuseFileSystem();
  let consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { consumers++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    const execution = new DurableExecution('produce |& copy', { commands, fs, limits: { maxPipelineBytes: 5 } });
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'outerr');
    assert.equal(consumers, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('sourced stderr pipelines retain program offsets and restore output before EXIT', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { producers++; await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 7 }; } },
    { name: 'copy', execute: async context => { consumers++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const body = 'trap \'record exit "$?"\' EXIT; set -e -o pipefail; produce |& copy; record wrong';
  const source = 'source /program >/out';
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let retained = false, merge = false;
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); retained = true; }
      if (event.kind === 'before-redirection' && event.fd === 2 && event.target === '1') {
        assert.equal(event.source, body); assert.equal(event.offset, body.indexOf('produce')); merge = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(retained && merge, true); assert.equal(producers, 1); assert.equal(consumers, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'outerr');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'exit|7\n'); assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
