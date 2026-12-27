import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('raw eval, sourced and trap text restores active AST frames without replacing bytes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  await writeFuseFile(fs, '/script', new Uint8Array([...new TextEncoder().encode('record '), 255]));
  try {
    for (const source of [`eval $'record \\xff'`, 'source /script', `trap $'record \\xff' EXIT; :`]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows, [[[255]]]); assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('decoded raw ANSI-C parameter syntax retains expansions and substitution progress', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new Uint8Array([254])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = `name=ok; record "\${missing:-$'\\xff$name'}" "\${missing:-$'\\xff$(emit)'}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [[[255,111,107], [255,254]]]); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('sourced byte here-document delimiters and literal bodies retain file and input ownership', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    effects++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const prefix = new TextEncoder().encode("copy <<$'\\xff'\n");
  await writeFuseFile(fs, '/script', new Uint8Array([...prefix, 254, 10, 255, 10]));
  const source = 'source /script';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual([...execution.result.stdout], [254,10]); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('root byte sources own their input and retain byte offsets and detached event sources', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [], offsets: number[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const prefix = new TextEncoder().encode('record 😀; ');
  const source = new Uint8Array([...prefix, ...new TextEncoder().encode('record '), 255]);
  const original = source.slice();
  try {
    for (const input of [42, {}, [255], null]) assert.throws(() => new DurableExecution(input as unknown as string, { fs, commands }), /source/i);
    let execution = new DurableExecution(source, { fs, commands });
    source.fill(0);
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      assert.deepEqual(event.source, [...original]);
      if (event.kind === 'before-command') offsets.push(event.offset);
      assert.ok(Array.isArray(event.source)); event.source.fill(0);
      execution = DurableExecution.restore(original, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(offsets, [0, prefix.length]);
    assert.deepEqual(rows, [[[240,159,152,128]], [[255]]]);
    assert.throws(() => DurableExecution.restore(new Uint8Array([...original, 32]), execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands }), /source/i);
  } finally { await fs.destroy(); }
});

test('text source offsets remain UTF-16 through supplementary characters and decoded parameter syntax', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'record', execute: () => ({ exitCode: 0 }) }]);
  const source = `record 😀; record "\${missing:-$'😀$(record)'}"; record end`;
  const offsets: number[] = [];
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command') offsets.push(event.offset);
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(offsets, [0, source.indexOf('record "'), source.indexOf('record)'), source.indexOf('record end')]);
  } finally { await fs.destroy(); }
});

test('raw dynamic source is deduplicated by bytes and forged source identities reject before effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `v=$'record \\xff'; eval "$v"; eval "$v"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while (true) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'record') break;
    }
    const checkpoint = execution.snapshot();
    for (const mutation of ['invalid', 'noncanonical', 'identity', 'frame', 'duplicate']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      assert.ok(Array.isArray(state.sources[0]!.source));
      if (mutation === 'invalid') state.sources[0]!.source = [256];
      else if (mutation === 'noncanonical') state.sources[0]!.source = [65];
      else if (mutation === 'identity') state.sources[0]!.source[state.sources[0]!.source.length - 1] = 254;
      else if (mutation === 'duplicate') state.sources.push(structuredClone(state.sources[0]!));
      else {
        const frame = state.frames.find(frame => frame.kind === 'eval')!;
        assert.equal(frame.kind, 'eval'); frame.source = [255];
      }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    await execution.run();
    assert.equal(effects, 2); assert.equal((JSON.parse(execution.snapshot()) as Snapshot).sources.length, 1);
  } finally { await fs.destroy(); }
});

test('raw signal handlers and nested eval functions retain bytes inside streaming pipeline tasks', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let copies = 0, emits = 0, delivered = false;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { emits++; await context.stdout.write(getCommandArguments(context).bytes(0) ?? new Uint8Array([254])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = `eval $'f() { trap "record \\xff" USR1; record ready; record "\`emit\`"; emit \\xff; }; f' | copy`;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'ready') { execution.deliverSignal('USR1'); delivered = true; }
      if (event.kind === 'before-dispatch' && event.args[0] === 'record' && Array.isArray(event.args[1])) {
        assert.ok(Array.isArray(event.source));
        if (event.args[1][0] === 255) {
          for (const field of ['definition', 'handler', 'frame']) {
            const state = JSON.parse(execution.snapshot()) as Snapshot;
            const task = Object.values(state.tasks).find(task => task.frames.some(frame => frame.kind === 'trap'))!;
            if (field === 'definition') task.traps.USR1!.source = [65];
            else if (field === 'handler') {
              const frame = task.frames.find(frame => frame.kind === 'signal')!;
              assert.equal(frame.kind, 'signal'); frame.handler!.source = [254];
            } else {
              const frame = task.frames.find(frame => frame.kind === 'trap')!;
              assert.equal(frame.kind, 'trap'); frame.source = [255];
            }
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
          }
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(delivered, true); assert.equal(emits, 2); assert.equal(copies, 1);
    assert.deepEqual(rows, [[[255]], [[114,101,97,100,121]], [[254]]]);
    assert.deepEqual([...execution.result.stdout], [255]);
  } finally { await fs.destroy(); }
});

test('raw queued shell output validates byte source identities before resuming partial writes', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = `eval $'missing #\\xff' |& copy`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), checked = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-shell-write') {
        assert.ok(Array.isArray(event.source));
        const snapshot = execution.snapshot();
        for (const field of ['boundary', 'write']) for (const value of [[256], [65], [255]]) {
          const state = JSON.parse(snapshot) as Snapshot;
          const task = Object.values(state.tasks).find(task => task.writes.length)!;
          if (field === 'boundary') task.boundary!.source = value;
          else task.writes[0]!.source = value;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'missing: command not found\n');
  } finally { await fs.destroy(); }
});

test('source reads join split multibyte characters and retain raw bytes without rereading after restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const read = fs.read.bind(fs);
  let reads = 0;
  fs.read = (...args) => { reads++; return read(...args); };
  try {
    for (const raw of [false, true]) {
      rows.length = 0; reads = 0;
      const prefix = new TextEncoder().encode(' '.repeat(65528) + 'record ');
      const bytes = new Uint8Array([...prefix, 240,159,152,128, ...(raw ? [255] : [])]);
      await writeFuseFile(fs, '/script', bytes);
      const source = 'source /script';
      let execution = new DurableExecution(source, { fs, commands, limits: { maxInputBytes: bytes.length } });
      for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'source-enter') await writeFuseFile(fs, '/script', new TextEncoder().encode('record changed'));
        if (event.kind === 'before-dispatch' && event.args[0] === 'record') {
          assert.equal(Array.isArray(event.source), raw);
          assert.equal(event.offset, 65528);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(reads, 3);
      assert.deepEqual(rows, [[[240,159,152,128, ...(raw ? [255] : [])]]]);
      assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, bytes.length);
      assert.throws(() => DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, limits: { maxInputBytes: bytes.length - 1 } }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});
