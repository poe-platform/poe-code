import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding } from './index.js';

// Recorded Bash ordering: CHLD sees the failed command's scope; EXIT sees its unwound scope.
for (const [body, status, stdout, file] of [
  ['fail', 7, 'child 7 unset\nexit 7\n', null],
  ['missing', 127, 'child 127 unset\nexit 127\n', null],
  ['fail >/output', 7, 'child 7 unset\nexit 7\n', ''],
  ['fail >/output </missing', 1, 'child 1 unset\nexit 1\n', ''],
  ['f(){ local x=local; fail; }; f', 7, 'child 7 local\nexit 7\n', null],
  ['f(){ local x=local; fail; }; f >/output', 7, 'exit 7\n', 'child 7 local\n'],
  ['{ fail; } >/output', 7, 'exit 7\n', 'child 7 unset\n'],
  ['set -o pipefail; fail | :', 7, 'child 7 unset\nchild 0 unset\nexit 7\n', null],
] as const) test(`child batches run before errexit without losing their scope: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'echo', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap 'echo child "$?" "${'${x-unset}'}"' CHLD; trap 'echo exit "$?"' EXIT; ${body}; echo bad`;
  let execution = new DurableExecution(source, { fs, files, commands });
  try {
    for (let step = 0; step < 600 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, files, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout);
    if (file !== null) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), file);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

for (const [action, status] of [['exit 9', 9], ['return 8', 8], ['false', 7]] as const)
  test(`a child handler can transfer control while an errexit is pending: ${action}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'fail', execute: () => ({ exitCode: 7 }) },
      { name: 'false', execute: () => ({ exitCode: 1 }) },
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `set -e; trap 'echo child; ${action}; echo bad' CHLD; trap 'echo exit "$?"' EXIT; f(){ fail; echo bad; }; f; echo bad`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 400 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
      assert.deepEqual(rows, [['child'], ['exit', String(status)]]);
    } finally { await fs.destroy(); }
  });

for (const source of [
  `trap 'exit 9' CHLD; f(){ fail; }; f`,
  `trap h CHLD; h(){ exit 9; }; fail`,
]) test(`an explicit child-handler exit keeps its function context: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'fail', execute: () => ({ exitCode: 7 }) }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 9);
  } finally { await fs.destroy(); }
});

test('EXIT can override a status restored by an automatic child handler', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'fail', execute: () => ({ exitCode: 7 }) }]);
  const source = `trap 'exit 9' CHLD; trap 'exit 42' EXIT; fail`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 42);
  } finally { await fs.destroy(); }
});

test('a live pause before fatal child cleanup retains locals without repeating the failure', async () => {
  const fs = createMemoryFuseFileSystem(), abort = new AbortController(), rows: string[][] = [];
  let failures = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap 'echo child "$x" "$?"' CHLD; trap 'echo exit "$?"' EXIT; f(){ local x=local; fail; }; f`;
  const execution = new DurableExecution(source, { fs, commands, signal: abort.signal, limits: { maxCommands: 20 } });
  const paused = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'trap-enter' && event.signal === 'CHLD') { paused.resolve(); return 'pause'; }
  } });
  const completed = running.then(() => { paused.resolve(); }, () => { paused.resolve(); });
  try {
    await paused.promise; await execution.pause();
    assert.equal(execution.executionState, 'paused'); assert.equal(failures, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(); abort.abort(); await completed;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 1000 } });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxCommands, 20);
    await restored.run(); assert.equal(failures, 1); assert.equal(restored.result.exitCode, 7);
    assert.deepEqual(rows, [['child', 'local', '7'], ['exit', '7']]);
  } finally { abort.abort(); await completed; await fs.destroy(); }
});

test('KILL bypasses pending child cleanup and closes the failed command descriptors', async () => {
  const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>();
  let failures = 0, effects = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap effect CHLD; trap effect EXIT; fail >/output`;
  let execution = new DurableExecution(source, { fs, files, commands });
  try {
    for (let step = 0; step < 250 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (!killed && event.kind === 'after-command' && JSON.parse(execution.snapshot()).frames.at(-1)?.kind === 'unwind') { execution.deliverSignal('KILL'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, files, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(killed, true); assert.equal(failures, 1); assert.equal(effects, 0); assert.equal(files.size, 0);
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
  } finally { await fs.destroy(); }
});

test('restore rejects child dispatch outside the fatal cleanup phase', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap effect CHLD; fail`;
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let step = 0; step < 150; step++) {
      const event = await execution.step();
      if (event.kind === 'signal' && event.signal === 'CHLD') { reached = true; break; }
    }
    assert.equal(reached, true);
    const snapshot = execution.snapshot();
    for (const mutation of ['phase', 'signal', 'batch', 'exit', 'version']) {
      const state = JSON.parse(snapshot), unwind = state.frames.at(-2), signal = state.frames.at(-1);
      if (mutation === 'phase') unwind.cleanup.phase = 'unwind';
      else if (mutation === 'signal') signal.signal = 'USR1';
      else if (mutation === 'batch') delete signal.children;
      else if (mutation === 'exit') unwind.childExit = 'true';
      else state.version = 148;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    assert.equal(effects, 0); await execution.run(); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});
