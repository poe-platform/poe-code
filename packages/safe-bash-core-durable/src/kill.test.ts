import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash builtin option and signal-name behavior. These tests use virtual jobs only.
for (const [source, status, stdout, diagnostic] of [
  ['kill -l HUP 129 TERM 143 0 RTMIN+30', 0, '1\nHUP\n15\nTERM\nEXIT\n64\n', ''],
  ['kill -l BOGUS TERM', 1, '15\n', 'invalid signal specification'],
  ['kill -l 130 999 0', 1, 'INT\nEXIT\n', 'invalid signal specification'],
  ['kill -l 32 33', 0, '', ''],
  ['kill -l 128', 1, '', 'invalid signal specification'],
  ['kill -s', 1, '', 'option requires an argument'],
  ['kill -q', 1, '', 'invalid signal specification'],
  ['kill', 2, '', 'usage: kill'],
  ['kill -s TERM', 2, '', 'usage: kill'],
  ['builtin kill -l HUP', 0, '1\n', ''],
  ['command kill -l TERM', 0, '15\n', ''],
  ['type -t kill', 0, 'builtin\n', ''],
] as const) test(`kill options and listings survive every checkpoint: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout);
    const stderr = new TextDecoder().decode(execution.result.stderr);
    if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr); else assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});

for (const [signal, status] of [['TERM', 143], ['KILL', 137], ['USR1', 138]] as const)
  test(`kill delivers ${signal} to a virtual background job across restores`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const source = `while :; do :; done & kill -${signal} "$!"; wait "$!"`;
    let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100, maxLoopIterations: 100 } });
    try {
      for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
      assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });

test('kill zero probes an active job without delivering a signal', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `while :; do :; done & kill -0 "$!"; echo probe "$?"; kill -KILL "$!"; wait "$!"`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100, maxLoopIterations: 100 } });
  try {
    for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.deepEqual(rows, [['probe', '0']]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const number of [32, 33]) test(`reserved numeric signal ${number} can be trapped and listed`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap : ${number}; trap -p; trap - ${number}`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    while (execution.executionState !== 'finished') {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(new TextDecoder().decode(execution.result.stdout), `trap -- ':' ${number}\n`);
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const [label, source, status, rows, diagnostic] of [
  ['partial success', 'while :; do :; done & kill -0 999 "$!"; echo "$?"; kill -KILL "$!"; wait "$!"', 137, [['0']], 'No such process'],
  ['invalid target', 'kill -0 nope 999', 1, [], 'arguments must be process or job IDs'],
  ['missing job', 'kill %99', 1, [], 'no such job'],
  ['stopped job', 'while :; do :; done & kill -STOP "$!"; kill -CONT "$!"; kill -KILL "$!"; wait "$!"', 137, [], ''],
  ['stopped job KILL', 'while :; do :; done & kill -STOP "$!"; kill -KILL "$!"; wait "$!"', 137, [], ''],
  ['reserved signal', 'while :; do :; done & kill -32 "$!"; wait "$!"', 160, [], ''],
  ['normalized pid', 'while :; do :; done & kill -0 " +000$!"; echo "$?"; kill -KILL "$!"; wait "$!"', 137, [['0']], ''],
  ['nonexistent group', ': & wait; while :; do :; done & kill -0 -- "-$!"; echo "$?"; kill -KILL "$!"; wait "$!"', 137, [['1']], 'No such process'],
  ['inherited job', 'while :; do :; done & (kill -KILL %1); echo "$?"; kill -KILL "$!"; wait "$!"', 137, [['1']], 'no such job'],
] as const) test(`kill recovery: ${label}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 250, maxLoopIterations: 250 } });
  try {
    for (let step = 0; step < 3000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status); assert.deepEqual(calls, rows);
    const stderr = new TextDecoder().decode(execution.result.stderr);
    if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr); else assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});

for (const monitor of [false, true]) for (const selector of ['%1', '0', '-4']) {
  if (!monitor && selector === '-4') continue;
  test(`kill pipeline handlers exactly once across each delivery: monitor=${monitor}, target=${selector}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [], delivered: string[] = [];
    const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
    const source = `${monitor ? 'set -m;' : ''}
      trap 'echo parent' USR1
      { trap 'echo left; exit 0' USR1; : > /left; while :; do :; done; } |
      { trap 'echo right; exit 0' USR1; : > /right; while :; do :; done; } &
      until [[ -f /left && -f /right ]]; do :; done
      kill -USR1 -- ${selector}; ${monitor && selector === '0' ? 'kill -USR1 %1;' : ''} wait "$!"`;
    let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 500, maxLoopIterations: 500 } });
    try {
      for (let step = 0; step < 5000 && execution.executionState !== 'finished'; step++) {
        const event = await execution.step();
        if (event.kind === 'before-kill-delivery') delivered.push(event.target);
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.map(row => row[0]).sort(), selector === '0' ? ['left', 'parent', 'right'] : ['left', 'right']);
      assert.deepEqual([...delivered].sort(), selector === '0' ? ['2', '4', '5'] : ['4', '5']);
      assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });
}

for (const selector of ['%1', '-1']) test(`kill delivers to nested controlled group members: ${selector}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], delivered: string[] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -m
    { trap 'echo owner; exit 0' USR1
      { trap 'echo nested; exit 0' USR1; : > /nested; while :; do :; done; } &
      : > /owner; while :; do :; done
    } &
    until [[ -f /owner && -f /nested ]]; do :; done
    kill -USR1 -- ${selector}; wait "$!"`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 400, maxLoopIterations: 400 } });
  try {
    for (let step = 0; step < 5000 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step(); if (event.kind === 'before-kill-delivery') delivered.push(event.target);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows.map(row => row[0]).sort(), ['nested', 'owner']); assert.deepEqual(delivered.sort(), ["3","4"]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('kill rejects malformed saved delivery progress and a substituted positive PID', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'while :; do :; done & while :; do :; done & kill -KILL "$!"';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let checkpoint = '';
    for (let step = 0; step < 200; step++) {
      const event = await execution.step(); if (event.kind === 'before-kill-delivery') { checkpoint = execution.snapshot(); break; }
    }
    assert.ok(checkpoint);
    for (const mutation of ['cursor-negative', 'cursor-end', 'index', 'phase', 'duplicate', 'unallocated', 'pid', 'operand', 'signal', 'status', 'version']) {
      const snapshot = JSON.parse(checkpoint), frame = snapshot.frames.at(-1);
      if (mutation === 'cursor-negative') frame.cursor = -1;
      if (mutation === 'cursor-end') frame.cursor = frame.selected.length;
      if (mutation === 'index') frame.index = frame.args.length;
      if (mutation === 'phase') frame.phase = 'finish';
      if (mutation === 'duplicate') frame.selected.push(frame.selected[0]);
      if (mutation === 'unallocated') frame.selected = [String(snapshot.nextTask)];
      if (mutation === 'pid') frame.selected = ['1'];
      if (mutation === 'operand') frame.args[frame.index] = 'nope';
      if (mutation === 'signal') frame.args[1] = '-BOGUS';
      if (mutation === 'status') frame.status = 2;
      if (mutation === 'version') snapshot.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /Invalid durable shell snapshot/, mutation);
    }
  } finally { await fs.destroy(); }
});

for (const [source, status, output, diagnostic] of [
  ['kill -n', 1, '', 'option requires an argument'],
  ['kill -lL', 1, '', 'invalid signal specification'],
  ['kill --signal=TERM 999', 1, '', 'invalid signal specification'],
  ['kill -l 160 161 +1 01 exit', 0, 'HUP\nHUP\n0\n', ''],
  ['kill -l SIG32 SIG33 SIGTERM', 1, '15\n', 'invalid signal specification'],
  ['kill -l -- -1 128 193 TERM', 1, '15\n', 'invalid signal specification'],
  ['kill -l -sTERM HUP', 0, '1\n', ''],
  ['kill -n0 999', 1, '', 'No such process'],
  ['kill -sEXIT 999', 1, '', 'No such process'],
  ['kill -s +1 999', 1, '', 'No such process'],
  ['kill -s " 1" 999', 1, '', 'No such process'],
  ['kill -0 -- "999 "', 1, '', 'No such process'],
  ['kill -l " 1" "1 " -0', 0, 'HUP\nHUP\nEXIT\n', ''],
  ['kill -TERM -9 999', 1, '', 'No such process'],
  ['kill -l >&-', 1, '', 'kill: write error: bad file descriptor'],
  ['kill -l TERM >&-', 1, '', 'kill: write error: bad file descriptor'],
  ['while :; do :; done | while :; do :; done & kill -KILL %1; wait "$!"', 137, '', ''],
] as const) test(`kill option and early-pipeline recovery: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100, maxLoopIterations: 100 } });
  try {
    for (let step = 0; step < 2000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), output);
    const stderr = new TextDecoder().decode(execution.result.stderr);
    if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr); else assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});

for (const option of ['-l', '-L']) test(`kill ${option} streams the full catalog through a bounded pipeline`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = `trap -l; kill ${option} | copy`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let step = 0; step < 8000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    const output = new TextDecoder().decode(execution.result.stdout), half = output.length / 2;
    assert.ok(output.startsWith(' 1) SIGHUP\t 2) SIGINT')); assert.equal(output.slice(0, half), output.slice(half));
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('kill work remains charged across repeated restores', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'while :; do kill -0 0; done';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 8 } });
  try {
    await assert.rejects(async () => {
      for (let step = 0; step < 500; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxCommands: 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Command limit exceeded/);
  } finally { await fs.destroy(); }
});

test('live pause between pipeline signal deliveries resumes without repeating the first', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `{ trap 'echo left; exit 0' USR1; while :; do :; done; } |
    { trap 'echo right; exit 0' USR1; while :; do :; done; } &
    for i in {1..8}; do :; done; kill -USR1 %1; wait "$!"`;
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxCommands: 150 } });
  const reached = Promise.withResolvers<void>(); let deliveries = 0;
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-kill-delivery' && ++deliveries === 2) { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot(), frame = JSON.parse(checkpoint).frames.at(-1);
    assert.equal(frame.kind, 'kill'); assert.equal(frame.cursor, 1);
    controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    await restored.run();
    assert.equal(restored.result.exitCode, 0); assert.deepEqual(rows.map(row => row[0]).sort(), ['left', 'right']);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});
