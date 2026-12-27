import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('select syntax errors identify the loop before execution', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['select x unexpected; do :; done']) {
      assert.throws(() => new DurableExecution(source, { fs, commands }), /select-loop/);
    }
    for (const source of ['select x in red; :; done', 'select x in red; do :', 'select x in red; do; done']) {
      assert.throws(() => new DurableExecution(source, { fs, commands }), SyntaxError);
    }
  } finally { await fs.destroy(); }
});

test('select retains raw menu and chosen bytes across restore and redirection', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "select x in $'\\377' plain; do printf '%s' \"$x\"; break; done 2>&1";
  let execution = new DurableExecution(source, { fs, commands, stdin: '1\n' });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual([...execution.result.stdout], [...new TextEncoder().encode('1) '), 255, ...new TextEncoder().encode('\n2) plain\n#? '), 255]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('select streams split replies and closes an unbounded producer after break', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let launches = 0, closed = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => {
      launches++;
      try { for (;;) for (const chunk of ['\\', '\n', '0', '2', '\n']) await context.stdout.write(new TextEncoder().encode(chunk)); }
      finally { closed++; }
    } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | select x in red blue; do record "$x" "$REPLY"; break; done';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['blue', '02']]); assert.equal(launches, 1); assert.equal(closed, 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '1) red\n2) blue\n#? ');
  } finally { await fs.destroy(); }
});

for (const signal of ['USR1', 'TERM'] as const) test('select retains a chosen value while handling ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'REPLY=1; x=signal' USR1; trap 'record exit "$x" "$REPLY"' EXIT; select x in red blue; do record body "$x" "$REPLY"; break; done`;
  let execution = new DurableExecution(source, { fs, commands, stdin: '2\n' }), delivered = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'select-choice') { execution.deliverSignal(signal); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, signal === 'USR1' ? 0 : 143);
    assert.deepEqual(rows, signal === 'USR1' ? [['body', 'blue', '1'], ['exit', 'blue', '1']] : [['exit', '', '2']]);
  } finally { await fs.destroy(); }
});

test('select pauses during a file read and restores without reading the same input again', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('2\nremaining\n'));
  const original = fs.read.bind(fs), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let reads = 0;
  fs.read = async (...args) => { reads++; started.resolve(); await finish.promise; return original(...args); };
  const commands = new CommandRegistry(), source = '{ select x in red blue; do break; done; read tail; } </input';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-read-started') break;
    await started.promise; await execution.pause();
    const snapshot = execution.snapshot(); finish.resolve();
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(reads, 1);
    const state = JSON.parse(restored.snapshot()) as Snapshot;
    assert.equal(state.variables.x, 'blue'); assert.equal(state.variables.tail, 'remaining');
    assert.equal(restored.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('blank select replies consume the cumulative iteration budget across restores', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'for outer in once; do select x in red blue; do break; done; done';
  let execution = new DurableExecution(source, { fs, commands, stdin: '\n\n2\n', limits: { maxLoopIterations: 3 } });
  let state = JSON.parse(execution.snapshot()) as Snapshot;
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 200; count++) {
        assert.notEqual((await execution.step()).kind, 'finished');
        state = JSON.parse(execution.snapshot()) as Snapshot;
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxLoopIterations: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Loop iteration limit/);
    assert.equal(state.iterations, 3); assert.equal(state.inputBytes, 2); assert.equal(state.variables.x, undefined);
    assert.equal(state.limits.maxLoopIterations, 3);
  } finally { await fs.destroy(); }
});

test('select input deadlines survive pause and restore', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'TMOUT=1; select x in red blue; do break; done';
  let execution = new DurableExecution(source, { fs, commands, stdin: '2\n' });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read') break;
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).frames.at(-1)?.kind, 'read');
    now += 1001;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await execution.run()).exitCode, 1);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '\n');
  } finally { await fs.destroy(); }
});

test('exported select functions remain executable with positional choices after source transfer', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; let body = '';
  const commands = new CommandRegistry([
    { name: 'transport', execute: context => { body = context.env['BASH_FUNC_f%%']!; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    await new DurableExecution('f(){ select x; do record "$x"; break; done; }; export -f f; transport', { fs, commands }).run();
    assert.ok(body.includes('select x'));
    const source = 'f' + body + '\nf red blue';
    let execution = new DurableExecution(source, { fs, commands, stdin: '2\n' });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['blue']]);
  } finally { await fs.destroy(); }
});

test('select rejects malformed progress, chosen values and input frames before executing a body', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'select x in red blue; do :; done';
  const execution = new DurableExecution(source, { fs, commands, stdin: '2\n' });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read') break;
    for (const mutation of ['fd', 'raw', 'name', 'parent', 'input-phase']) {
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      const reader = state.frames.at(-1)!, frame = state.frames.at(-2)!;
      assert.equal(reader.kind, 'read'); assert.equal(frame.kind, 'select');
      if (reader.kind !== 'read' || frame.kind !== 'select') throw new Error('missing select reader');
      if (mutation === 'fd') reader.fd = 2;
      if (mutation === 'raw') reader.raw = true;
      if (mutation === 'name') reader.names = ['x'];
      if (mutation === 'parent') state.frames.splice(-2, 1);
      if (mutation === 'input-phase') reader.phase = 'array-clear';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'select-choice') break;
    for (const mutation of ['phase', 'index', 'rows', 'word', 'selected', 'empty', 'menu']) {
      const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1)!;
      if (frame.kind !== 'select') throw new Error('missing select choice');
      if (mutation === 'phase') frame.phase = 'expand';
      if (mutation === 'index') frame.index = state.iterations + 1;
      if (mutation === 'rows') frame.rows = ['a', 'b', 'c'];
      if (mutation === 'word') frame.word = 0;
      if (mutation === 'selected') frame.selected = 'red';
      if (mutation === 'empty') frame.selected = null;
      if (mutation === 'menu') frame.menu = 100;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
