import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash results; no reference processes or wall-clock sleeps in the suite.
test('zero-timeout readiness preserves variables, input cursors and descriptor validation at every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=old; read -t0 bad-name; record "$?" "$x"; read -t0 -n0 x; record "$?" "$x"; read x; record "$?" "$x"; read -t0 x; record "$?" "$x"; read -t0 -u7 x; record "$?" "$x"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'hi\n' });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['0', 'old'], ['0', 'old'], ['0', 'hi'], ['0', 'hi'], ['1', 'hi']]);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 3);
  } finally { await fs.destroy(); }
});

test('timeout operands retain Bash decimal grammar, errors and microsecond rounding', async t => {
  t.mock.method(Date, 'now', () => 100_000);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string, string][] = [
    ['-t +1', '0', 'hi'], ['-t 1.', '0', 'hi'], ['-t 00.01', '0', 'hi'], ['-t 2147483648', '0', 'hi'],
    ['-t .', '0', 'old'], ["-t ''", '0', 'old'], ['-t +', '0', 'old'], ['-t +.', '0', 'old'], ['-t -0', '0', 'old'], ['-t -.0', '0', 'old'], ['-t 0.0000001', '0', 'old'],
    ['-t .00000049', '0', 'old'], ['-t -.00000049', '0', 'old'], ['-t .0000005', '0', 'hi'], ['-t .0000009', '0', 'hi'], ['-t -.0000005', '0', 'hi'],
    ['-t -.1', '0', 'hi'], ['-t -.9999999', '0', 'hi'], ['-t -1.1', '1', 'old'],
    ['-t 9223372036854775808', '1', 'old'], ['-t 18446744073709551616', '0', 'old'], ['-t 18446744073709551617', '0', 'hi'], ['-t -9223372036854775809', '0', 'hi'],
    ['-t -1', '1', 'old'], ["-t ' .1'", '1', 'old'], ['-t 1e0', '1', 'old'], ['-t 0x1', '1', 'old'], ['-t NaN', '1', 'old'], ['-t 1.2.3', '1', 'old'], ['-t', '2', 'old'],
  ];
  try {
    for (const [options, status, value] of fixtures) {
      const source = `x=old; read ${options}${options === '-t' ? '' : ' x'} <<<hi; record "$?" "$x"`;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', source); assert.deepEqual(rows.splice(0), [[status, value]], source);
    }
  } finally { await fs.destroy(); }
});

for (const options of ['-t .9999999', '-t 0.9999995', '-t 1.0000004']) test('rounded read deadlines carry fractional seconds across checkpoints: ' + options, async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'read ' + options + ' x'; let execution = new DurableExecution(source, { fs, commands, stdin: 'unread\n' });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-read') break;
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.frames.at(-1).timeout, 1000); assert.equal(saved.frames.at(-1).deadline, 101_000);
    now = 101_000;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run(); assert.equal(execution.result.exitCode, 142); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

for (const read of ['read -t1', 'TMOUT=1 read', 'TMOUT=bad read -t1']) test('partial timed input retains its original deadline and assignment state: ' + read, async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let release!: () => void, calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([
    { name: 'producer', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('one two')); await gate; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `producer | { ${read} a b; record "$?" "$a" "$b"; }`;
  let execution = new DurableExecution(source, { fs, commands }); let expired = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (!expired && Object.values(saved.tasks).some(task => task.frames.some(frame => frame.kind === 'read' && frame.bytes.length === 7))) { now += 1001; expired = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (rows.length) release();
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(expired, true); assert.equal(calls, 1);
    assert.deepEqual(rows, [['142', 'one', 'two']]); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 7);
  } finally { release(); await fs.destroy(); }
});

test('regular-file reads ignore elapsed timeouts and preserve their open cursor on restore', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/input', new TextEncoder().encode('first\nsecond\n'));
  const source = '{ read -t1 a; record "$?" "$a"; read -t0 a; record "$?" "$a"; read -t1 b; record "$?" "$b"; } </input';
  let execution = new DurableExecution(source, { fs, commands, files });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); now += 2000; execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0', 'first'], ['0', 'first'], ['0', 'second']]);
  } finally { await fs.destroy(); }
});

test('scheduler wakes a blocked timed reader and does not publish ALRM as a host signal', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([
    { name: 'producer', execute: async () => { await gate; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'producer | { trap "record alarm" ALRM; read -t1 a; record "$?" "$a"; }';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-read') break;
    }
    let settled = false;
    const pending = execution.step().then(event => { settled = true; return event; });
    for (let turn = 0; turn < 100; turn++) await Promise.resolve();
    assert.equal(settled, false);
    t.mock.timers.tick(1001);
    const event = await pending; assert.equal(event.kind, 'before-read-assignment');
    release();
    await execution.run(); assert.deepEqual(rows, [['142', '']]);
  } finally { release(); await fs.destroy(); }
});

for (const input of ['', 'ready\n']) test('pipe readiness distinguishes blocked input, buffered bytes and EOF without reading: ' + JSON.stringify(input), async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([
    { name: 'producer', execute: async context => { if (input) await context.stdout.write(new TextEncoder().encode(input)); await gate; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); if (rows.length === 1) release(); return { exitCode: 0 }; } },
  ]);
  const source = 'producer | { x=old; read -t0 x; record "$?" "$x"; read x; record "$?" "$x"; read x; read -t0 x; record "$?" "$x"; }';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[input ? '0' : '1', 'old'], [input ? '0' : '1', input ? 'ready' : ''], ['0', '']]);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, input.length);
  } finally { release(); await fs.destroy(); }
});

test('completed timed input retains success after the deadline while pending polls override TMOUT', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'TMOUT=1; x=old; read -t0 x; record "$?" "$x"; read x; record "$?" "$x"; TMOUT=bad; read x; record "$?" "$x"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'first\nsecond\n' });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'before-read-assignment') now += 2000;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0', 'old'], ['0', 'first'], ['0', 'second']]);
  } finally { await fs.destroy(); }
});

test('paused timed reads expire without consuming available bytes and preserve timeout status through errexit cleanup', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set -e; trap \'record exit "$?" "$x"\' EXIT; x=old; read -t1 x; record skipped';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'still unread\n' });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'before-read') now += 2000;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 142);
    assert.deepEqual(rows, [['exit', '142', '']]); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

test('timeout snapshots reject invalid deadlines, poll progress and fabricated timeout results', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'read -t1 x';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'before-read') break;
    const saved = JSON.parse(execution.snapshot()) as Snapshot;
    for (const change of [{ deadline: -1 }, { deadline: null }, { deadline: '100' }, { deadline: 1e100 }, { timeout: -1 }, { timeout: 1e100 }, { timeout: 0 }, { timeout: null }, { status: 142 }]) {
      const invalid = structuredClone(saved); Object.assign(invalid.frames.at(-1)!, change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i, JSON.stringify(change));
    }
    const invalid = structuredClone(saved); delete (invalid.frames.at(-1)! as { deadline?: number }).deadline;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test('pause wakes a blocked reader without losing its deadline or retaining its scheduler timer', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const fs = createMemoryFuseFileSystem(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([{ name: 'producer', execute: async () => { await gate; return { exitCode: 0 }; } }]);
  const source = 'producer | read -t1 x';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read') break;
    const step = execution.step(); for (let count = 0; count < 100; count++) await Promise.resolve();
    await execution.pause(); assert.equal((await step).kind, 'waiting');
    const checkpoint = execution.snapshot(); t.mock.timers.tick(2000);
    assert.equal(execution.snapshot(), checkpoint);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await execution.step()).kind, 'before-read-assignment');
    release(); await execution.run(); assert.equal(execution.result.exitCode, 142);
  } finally { release(); await fs.destroy(); }
});

for (const signal of ['USR1', 'STOP'] as const) test('timed read deadline survives a signal handler or stopped task: ' + signal, async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "record handler" USR1; read -t1 x; record "$?" "$x"; read x; record "$?" "$x"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'remaining\n' }); let sent = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-read' && !sent) { execution.deliverSignal(signal, '0'); sent = true; }
      if (event.kind === 'signal' && event.signal === signal) {
        now += 2000; if (signal === 'STOP') execution.deliverSignal('CONT', '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [...(signal === 'USR1' ? [['handler']] : []), ['142', ''], ['0', 'remaining']]);
  } finally { await fs.destroy(); }
});

for (const read of ['read -a words', 'read "words[$(index)]"']) test('timeout assignment retains array state and evaluates subscripts once: ' + read, async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let release!: () => void, indices = 0; const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([
    { name: 'producer', execute: async context => { await context.stdout.write(new TextEncoder().encode('one two')); await gate; return { exitCode: 0 }; } },
    { name: 'index', execute: async context => { indices++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); release(); return { exitCode: 0 }; } },
  ]);
  const source = `producer | { words=(old keep); TMOUT=1 ${read}; record "$?" "\${words[@]}"; }`;
  let execution = new DurableExecution(source, { fs, commands }); let expired = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (!expired && Object.values(saved.tasks).some(task => task.frames.some(frame => frame.kind === 'read' && frame.bytes.length === 7))) { now += 2000; expired = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [read.includes('-a') ? ['142', 'one', 'two'] : ['142', 'old', 'keep', 'one two']]);
    assert.equal(indices, read.includes('-a') ? 0 : 1);
  } finally { release(); await fs.destroy(); }
});

test('readiness rechecks a descriptor closed by a signal handler before the poll', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "exec 0<&-" USR1; x=old; read -t0 x; record "$?" "$x"';
  let execution = new DurableExecution(source, { fs, commands }); let sent = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-read' && !sent) { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1', 'old']]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /invalid file descriptor/);
  } finally { await fs.destroy(); }
});

for (const redirect of ['>', '>>', '<>']) test('zero-timeout polling accepts open file descriptors regardless of access mode: ' + redirect, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=old; { read -t0 -u3 x; record "$?" "$x"; } 3${redirect}/file`;
  let execution = new DurableExecution(source, { fs, commands, files });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0', 'old']]); assert.equal(execution.result.stderr.length, 0);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

for (const closed of [false, true]) test('zero-timeout polling of a pipe writer observes reader closure: ' + closed, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await gate; return { exitCode: 0 }; } },
    { name: 'sink', execute: async context => { for await (const bytes of context.stdin) assert.equal(bytes.length, 0); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `{ ${closed ? 'gate;' : ''} x=old; read -t0 -u1 x; record "$?" "$x"; } | ${closed ? ':' : 'sink'}`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-pipe-close' && event.descriptor.endsWith(':r')) release();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[closed ? '0' : '1', 'old']]); assert.equal(execution.result.stderr.length, 0);
  } finally { release(); await fs.destroy(); }
});

test('zero-timeout polling of captured output returns not ready without a read error', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=old; read -t0 -u1 x; record "$?" "$x"; read -t0 -u2 x; record "$?" "$x"; value=$(read -t0 -u1 x; record "$?" "$x")';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1', 'old'], ['1', 'old'], ['1', 'old']]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
