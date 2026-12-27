import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const fixture of [
  { options: '', argv0: 'target', env: { KEEP: 'old', X: 'new' } },
  { options: '-a custom', argv0: 'custom', env: { KEEP: 'old', X: 'new' } },
  { options: '-acustom', argv0: 'custom', env: { KEEP: 'old', X: 'new' } },
  { options: '-l -a custom', argv0: '-custom', env: { KEEP: 'old', X: 'new' } },
  { options: '-cla custom', argv0: '-custom', env: {} },
  { options: '-c', argv0: 'target', env: {} },
  { options: '-a first -a last', argv0: 'last', env: { KEEP: 'old', X: 'new' } },
  { options: '--', argv0: 'target', env: { KEEP: 'old', X: 'new' } },
]) test('exec preserves replacement arguments and environment across every checkpoint: ' + fixture.options, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'target', execute: async context => {
    calls++; assert.equal(context.command, 'target'); assert.equal(context.argv0, fixture.argv0);
    assert.deepEqual(context.args, ['arg']); assert.deepEqual(context.env, fixture.env);
    await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 };
  } }]);
  const source = `export KEEP=old; target(){ exit 9; }; trap 'exit 12' EXIT; X=new exec ${fixture.options} target arg; exit 15`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7); assert.equal(calls, 1);
    assert.deepEqual([...execution.result.stdout], [88]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const launchFailure of [false, true]) for (const execfail of [false, true]) for (const exitCode of [126, 127]) test(`exec distinguishes launch failure from returned status: ${launchFailure}/${execfail}/${exitCode}`, async () => {
  const fs = createMemoryFuseFileSystem(); let attempts = 0, after = 0, traps = 0;
  const commands = new CommandRegistry([
    { name: 'target', execute: () => { attempts++; return { exitCode, launchFailure }; } },
    { name: 'after', execute: () => { after++; return { exitCode: 0 }; } },
    { name: 'handler', execute: () => { traps++; return { exitCode: 0 }; } },
  ]);
  const source = `${execfail ? 'shopt -s execfail; ' : ''}trap handler EXIT; exec target; after`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(attempts, 1);
    assert.equal(execution.result.exitCode, launchFailure && execfail ? 0 : exitCode);
    assert.equal(after, Number(launchFailure && execfail)); assert.equal(traps, Number(launchFailure && execfail));
  } finally { await fs.destroy(); }
});

for (const source of [
  'exec 3>file; { exec 3>second; emit X >&3; } 3>third; emit Y >&3',
  '{ exec 10>second; emit X; } >file; emit Y',
  'exec >file 10>&- {fd}>second; emit X >&"$fd"; record "$?"',
]) test('exec commits its own descriptors while preserving outer undo ownership: ' + source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(''))); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join(''))); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0);
    const expected = source.startsWith('exec 3') ? { file: 'Y', second: 'X', third: '' }
      : source.startsWith('{') ? { file: 'X', second: '' } : { file: '<1>', second: '' };
    for (const [path, content] of Object.entries(expected)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/' + path)), content);
    assert.equal(new TextDecoder().decode(execution.result.stdout), source.startsWith('{') ? 'Y' : '');
  } finally { await fs.destroy(); }
});

test('launch failure restores the trap table present at launch after a prepared exec was interrupted', async () => {
  const fs = createMemoryFuseFileSystem(); let old = 0, latest = 0, delivered = false;
  const commands = new CommandRegistry([
    { name: 'target', execute: () => ({ exitCode: 126, launchFailure: true }) },
    { name: 'old', execute: () => { old++; return { exitCode: 0 }; } },
    { name: 'latest', execute: () => { latest++; return { exitCode: 0 }; } },
  ]);
  const source = "shopt -s execfail; trap old EXIT; trap 'trap latest EXIT' USR1; exec target";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-invocation' && !delivered) { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 126);
    assert.equal(old, 0); assert.equal(latest, 1);
  } finally { await fs.destroy(); }
});

test('repeated permanent closes release the last file alias before the next command', async () => {
  const fs = createMemoryFuseFileSystem(); let checks = 0;
  const commands = new CommandRegistry([{ name: 'probe', execute: () => { checks++; assert.equal(execution.files.size, 0); return { exitCode: 0 }; } }]);
  const source = 'for i in 1 2 3 4 5; do exec {fd}>file; exec {fd}>&-; probe; done';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(checks, 5);
  } finally { await fs.destroy(); }
});

test('a launched replacement resets caught signals and skips EXIT when terminated', async () => {
  const fs = createMemoryFuseFileSystem(); let handlers = 0, started = false, delivered = false;
  const commands = new CommandRegistry([
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
    { name: 'target', execute: async context => {
      started = true;
      await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
      return { exitCode: 0 };
    } },
  ]);
  const source = 'trap handler TERM EXIT; exec target; handler';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (started && !delivered) { delivered = true; execution.deliverSignal('TERM'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 143); assert.equal(handlers, 0); assert.ok(delivered);
  } finally { await fs.destroy(); }
});

test('exec producer and reader keep streaming and replace their stage without firing EXIT', async () => {
  const fs = createMemoryFuseFileSystem(); let producers = 0, consumers = 0, handlers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { producers++; for (;;) await context.stdout.write(new Uint8Array([120, 10])); } },
    { name: 'head', execute: async context => { consumers++; for await (const bytes of context.stdin) { await context.stdout.write(bytes); break; } return { exitCode: 0 }; } },
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
  ]);
  const source = 'set -o pipefail; { trap handler EXIT; exec produce; } | { trap handler EXIT; exec head; }';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.equal(producers, 1); assert.equal(consumers, 1); assert.equal(handlers, 0); assert.deepEqual([...execution.result.stdout], [120, 10]);
  } finally { await fs.destroy(); }
});

test('a live exec pause transfers redirections before replacement without replaying the launch', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let targets = 0, handlers = 0;
  const commands = new CommandRegistry([
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
    { name: 'target', execute: async context => {
      targets++; assert.equal(context.argv0, 'custom'); await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 };
    } },
  ]);
  const source = 'trap handler EXIT; exec -a custom target >file; handler', reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxCommands: 2 } });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'before-exec') { reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await execution.pause(); assert.equal(targets, 0); assert.equal(execution.files.size, 1);
    const checkpoint = execution.snapshot();
    await renameFusePath(fs, '/file', '/moved'); await writeFuseFile(fs, '/file', new TextEncoder().encode('replacement'));
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxCommands: 100 } });
    const stopped = new Error('old host stopped'); controller.abort(stopped); await assert.rejects(running, error => error === stopped);
    assert.equal((await restored.run()).exitCode, 7); assert.equal(targets, 1); assert.equal(handlers, 0); assert.equal(restored.files.size, 0);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).commands, 2);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).limits.maxCommands, 2);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'X');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'replacement');
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('a pending replacement resumes through explicit host recovery with argv0 and EXIT suppression intact', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let launches = 0, recoveries = 0, handlers = 0;
  const commands = new CommandRegistry([
    { name: 'target', execute: async context => { launches++; await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 }; } },
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
  ]);
  const source = 'trap handler EXIT; exec -cla custom target arg; handler', reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  let id = '';
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command-write') { id = event.invocation; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause(); assert.equal(launches, 1); assert.equal(execution.result.stdout.length, 0);
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, recoveries: new Map([[id, async (context, pending) => {
      recoveries++; assert.equal(context.argv0, '-custom'); assert.deepEqual(context.args, ['arg']); assert.deepEqual(context.env, {});
      assert.equal(pending.length, 1); await pending[0]!.result; return { exitCode: 7 };
    }]]), fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const stopped = new Error('old host stopped'); controller.abort(stopped); await assert.rejects(running, error => error === stopped);
    assert.equal((await restored.run()).exitCode, 7); assert.equal(launches, 1); assert.equal(recoveries, 1); assert.equal(handlers, 0);
    assert.deepEqual([...restored.result.stdout], [88]);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('replacement snapshots reject mismatched arguments, flags and trap ownership before invoking a command', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'target', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "trap ':' EXIT; exec -cla custom target";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) if ((await execution.step()).kind === 'before-invocation') break;
    const checkpoint = execution.snapshot();
    for (const mutation of ['index', 'argv0', 'clear', 'traps', 'fired', 'phase', 'command']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'simple' && frame.exec)!;
      assert.equal(frame.kind, 'simple');
      if (mutation === 'index') frame.exec!.index--;
      else if (mutation === 'argv0') frame.exec!.argv0 = 'different';
      else if (mutation === 'clear') frame.exec!.clear = false;
      else if (mutation === 'traps') Object.assign(frame.exec!, { traps: { EXIT: {} } });
      else if (mutation === 'fired') Object.assign(frame.exec!, { exitTrapFired: null });
      else if (mutation === 'phase') frame.phase = 'dispatch';
      else frame.args[0] = 'different';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    assert.throws(() => DurableExecution.restore(source, checkpoint, { fs, commands: new CommandRegistry() }), /prepared invocation/i);
    assert.equal(calls, 0);
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('exec help returns its option status and retains redirections even when stdout is closed', async () => {
  const fs = createMemoryFuseFileSystem(); const statuses: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { statuses.push(...context.args); return { exitCode: 0 }; } }]);
  try {
    for (const source of ['exec --help >file; record "$?"', 'exec --help >&-; record "$?"']) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stdout.length, 0);
    }
    assert.deepEqual(statuses, ['2', '2']); assert.ok(new TextDecoder().decode(await readFuseFile(fs, '/file')).includes('exec [-cl]'));
  } finally { await fs.destroy(); }
});

for (const body of ['{ exec >file; gate; }', '{ exec gate >file; }', '{ { exec gate >file; } 3>&-; }']) test('permanent exec redirects release unused pipes before their downstream reader waits: ' + body, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), eof = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await eof.promise; return { exitCode: 0 }; } },
    { name: 'drain', execute: async context => { for await (const bytes of context.stdin) assert.fail(`Unexpected pipe output: ${bytes.length}`); eof.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = body + ' | drain';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let checked = false;
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-invocation') {
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        const frame = Object.values(state.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation?.id === event.invocation);
        if (frame?.kind === 'simple' && frame.args[frame.exec?.index ?? 0] === 'gate') {
          assert.equal(Object.values(state.pipes)[0]!.writers, 0); checked = true;
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
  } finally { eof.resolve(); controller.abort(); if (execution.executionState !== 'finished') await execution.step().catch(() => {}); await fs.destroy(); }
});

test('replacement closes pipe aliases held only by outer temporary redirection backups', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), eof = Promise.withResolvers<void>();
  let waiting = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { waiting = true; await eof.promise; return { exitCode: 0 }; } },
    { name: 'drain', execute: async context => { for await (const bytes of context.stdin) assert.fail(`Unexpected pipe output: ${bytes.length}`); eof.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = '{ { exec gate >file; } >second; } | drain';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let checked = false;
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (waiting && event.kind === 'command-started') {
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        assert.equal(Object.values(state.pipes)[0]!.writers, 0); checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
  } finally { eof.resolve(); controller.abort(); if (execution.executionState !== 'finished') await execution.step().catch(() => {}); await fs.destroy(); }
});

test('lookup failure keeps outer backup descriptors available to the child EXIT trap', async () => {
  const fs = createMemoryFuseFileSystem(); let handlers = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { handlers++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = "{ trap 'emit failure >&10' EXIT; { exec target >file; } >second; } | copy";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(handlers, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'failure'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
