import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem, statFusePath, type FuseDescriptorSource } from '@poe-code/safe-fs/core';
import { getCommandArguments, symlinkFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of ['source <(produce); record "$?"', 'produce | source /dev/stdin; record "$?"', 'exec 7< <(produce); source /dev/fd/7; exec 7<&-; record "$?"']) for (const restore of [false, true]) test(`sourced pipes consume EOF before executing: ${source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  let produced = false;
  const body = 'record first\nrecord second\n';
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => {
      await context.stdout.write(new TextEncoder().encode('record first\n'));
      await context.stdout.write(new TextEncoder().encode('record second\n'));
      produced = true;
      return { exitCode: 0 };
    } },
    { name: 'record', execute: context => { assert.ok(produced, 'sourced command ran before the producer finished'); calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 600 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'source-leave') assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      if (event.kind === 'before-source-unit') { assert.ok(produced); assert.deepEqual(event.source, Array.from(new TextEncoder().encode(body))); }
      if (event.kind === 'before-dispatch' && event.args[0] === 'record' && event.args[1] === 'second') {
        assert.deepEqual(event.source, Array.from(new TextEncoder().encode(body))); assert.equal(event.offset, 13);
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['first'], ['second'], ['0']]);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.deepEqual(state.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

const fixtures: { body: string; rows: string[][]; script?: string; syntax?: boolean }[] = [
  { body: 'record first\nrecord last', rows: [['first'], ['last'], ['0']] },
  { body: '\n# comment\n\nrecord value\n', rows: [['value'], ['0']] },
  { body: 'record "first\nsecond"\nrecord x\\\ny\n', rows: [['first\nsecond'], ['xy'], ['0']] },
  { body: 'if :; then\nfor x in a b; do\nrecord "$x"\ndone\nfi\n', rows: [['a'], ['b'], ['0']] },
  { body: 'read -r value <<EOF\nhello\nEOF\nrecord "$value"\n', rows: [['hello'], ['0']] },
  { body: 'g ()\n{\nrecord inside\n}\ng\n', rows: [['inside'], ['0']] },
  { body: 'f(){ record "$1"; }\nrecord before\n', script: 'source <(produce); f after; record "$?"', rows: [['before'], ['after'], ['0']] },
  { body: 'record "$1" "$x"\nreturn 7\nrecord bad\n', script: 'x=parent; x=temporary source <(produce) supplied; record "$?" "$x"', rows: [['supplied', 'temporary'], ['7', 'parent']] },
  { body: 'record before\nrecord "unfinished\n', rows: [['before'], ['2']], syntax: true },
  { body: 'record before\nrecord bad; )\n', rows: [['before'], ['2']], syntax: true },
  { body: 'record before\nrecord <(record child)\n', rows: [['before'], ['/dev/fd/62'], ['child'], ['0']] },
  { body: 'record first\nrecord second\n', script: 'produce | source /dev/stdin; record "$?"', rows: [['first'], ['second'], ['0']] },
  { body: '', rows: [['0']] },
];
for (const { body, rows, script = 'source <(produce); record "$?"', syntax = false } of fixtures) test('streamed source preserves complete units across every boundary: ' + JSON.stringify(body) + '/' + script, async () => {
  const fs = createMemoryFuseFileSystem(); const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode(body)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    let execution = new DurableExecution(script, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let steps = 0; steps < 1600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(script, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, rows);
    assert.equal(Boolean(execution.result.stderr.length), syntax);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.deepEqual(state.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

for (const body of [
  "LC_ALL=C\nrecord $'\\u00e9'\nLC_ALL=C.UTF-8\nrecord $'\\u00e9'\n",
  "record 'é'\nrecord '😀'\nrecord done\n",
  "f(){ record 'é'; }\nrecord '😀'\nf\n",
]) test('streamed source retains byte offsets and per-unit parsing locale: ' + JSON.stringify(body), async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode(body)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'LC_ALL=C.UTF-8; source <(produce)';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, body.startsWith('LC_ALL') ? [['\\u00E9'], ['é']] : body.startsWith('f()') ? [['😀'], ['é']] : [['é'], ['😀'], ['done']]);
  } finally { await fs.destroy(); }
});

for (const input of ['effect \"unfinished\nmore\n', 'effect\neffect\neffect\n']) for (const limit of ['maxReadBytes', 'maxInputBytes'] as const) test('streamed source cannot reset ' + limit + ' by restoring: ' + JSON.stringify(input), async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'source /dev/stdin';
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: input, limits: { [limit]: 10 } });
    await assert.rejects(async () => {
      for (let steps = 0; steps < 80 && execution.executionState !== 'finished'; steps++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { [limit]: 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /byte limit exceeded/);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('streamed source validates descriptor, cursor, parsed extent and buffered bytes before effects', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, checked = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'source /dev/stdin', execution = new DurableExecution(source, { fs, commands, stdin: 'effect\neffect\n' });
  try {
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), saved = execution.snapshot();
      const original = (JSON.parse(saved) as Snapshot).frames.find(frame => frame.kind === 'source');
      if (original?.kind !== 'source' || !original.stream) continue;
      for (const mutation of ['descriptor', 'offset', 'bytes', 'origin', 'extent', 'eof'] as const) {
        const state = JSON.parse(saved) as Snapshot, frame = state.frames.find(frame => frame.kind === 'source')!;
        assert.equal(frame.kind, 'source');
        if (mutation === 'eof') {
          if (!['input', 'parse', 'body'].includes(frame.phase)) continue;
          frame.stream!.eof = !frame.stream!.eof;
        }
        if (mutation === 'descriptor') frame.stream!.descriptor = 'stdout';
        if (mutation === 'offset') frame.stream!.offset++;
        if (mutation === 'bytes') frame.stream!.bytes.push(256);
        if (mutation === 'origin') frame.stream!.origin = 0;
        if (mutation === 'extent') { const entry = state.sources.find(entry => entry.stream); if (!entry) continue; entry.end = 0; }
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, event.kind + '/' + mutation); checked++;
      }
    }
    assert.equal(calls, 2); assert.ok(checked > 20);
  } finally { await fs.destroy(); }
});

for (const script of ['source /dev/fd/7', 'source /dev/stdin </dev/fd/7', 'source /dev/./fd/7', 'source /alias/7', 'source /dev/./stdin </alias/7']) test('source streams a host descriptor and releases its read binding: ' + script, async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let released = 0, reads = 0, calls = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => ({ ...attr, type: 'fifo' }), access: async () => {},
    open: async () => ({
      getattr: async () => ({ ...attr, type: 'fifo' }),
      read: async () => { reads++; return reads === 1 ? new TextEncoder().encode('effect\n') : reads === 2 ? new TextEncoder().encode('effect\n') : new Uint8Array(); },
      release: async () => { released++; },
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  await symlinkFusePath(backing, '/dev/fd', '/alias');
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; assert.equal(reads, 3); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(script, { fs, commands });
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(script, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(calls, 2); assert.equal(reads, 3); assert.equal(released, script.includes('stdin') ? 2 : 1);
    assert.equal(execution.files.size, 0); assert.ok(await fs.getattr(fs.root));
  } finally { await fs.destroy(); }
});

test('a pending sourced device EOF pauses after complete input lines without executing them', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  const requested = Promise.withResolvers<void>(), response = Promise.withResolvers<Uint8Array>();
  let reads = 0, calls = 0, released = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({ getattr: async () => attr, read: async () => { reads++; if (reads === 1) return new TextEncoder().encode('effect\n'); requested.resolve(); return response.promise; }, release: async () => { released++; } }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /dev/fd/7', { fs, commands });
  const running = execution.run();
  try {
    await requested.promise; await execution.pause();
    const saved = execution.snapshot(); assert.equal(calls, 0);
    response.resolve(new Uint8Array());
    for (let tick = 0; tick < 50; tick++) await Promise.resolve();
    assert.equal(execution.snapshot(), saved);
    execution.resume(); await running;
    assert.equal(calls, 1); assert.equal(reads, 2); assert.equal(released, 1); assert.equal(execution.files.size, 0);
  } finally { response.resolve(new Uint8Array()); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('streamed source retains malformed UTF-8 bytes without changing earlier source offsets', async () => {
  const fs = createMemoryFuseFileSystem(); const rows: number[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(Array.from(getCommandArguments(context).bytes(0)!)); return { exitCode: 0 }; } }]);
  const body = Uint8Array.from([...new TextEncoder().encode("record 'é'\nrecord '"), 255, ...new TextEncoder().encode("'\nrecord done\n")]);
  const source = 'source /dev/stdin';
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: body });
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [[195, 169], [255], [100, 111, 110, 101]]);
  } finally { await fs.destroy(); }
});

test('a signal at the streamed parsing boundary selects the next input unit locale', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "LC_ALL=C.UTF-8; trap 'LC_ALL=C' USR1; source /dev/stdin";
  let delivered = false;
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: "record $'\\u00e9'\n" });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-source-unit' && !delivered) { execution.deliverSignal('USR1'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.deepEqual(rows, [['\\u00E9']]);
  } finally { await fs.destroy(); }
});

test('repeated backticks in a streamed unit reuse their compiled source across restores', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'source /dev/stdin';
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: 'for n in 1 2 3; do value=`effect`; done\n' });
    for (let steps = 0; steps < 180 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 3);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).sources.filter(entry => entry.backtick !== undefined).length, 1);
  } finally { await fs.destroy(); }
});
