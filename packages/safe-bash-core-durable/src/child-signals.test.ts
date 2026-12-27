import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Foreground counts follow Bash. In the concurrent fixtures the second child finishes during
// the first handler, so that notification is suppressed. echo models a hosted builtin.
for (const [body, count] of [
  [': & wait', 1],
  [': & : & wait', 1],
  [': & wait; : & wait', 2],
  [': | :', 2],
  [': | : | :', 3],
  [': | : & wait', 1],
  ['set -m; : | :', 2],
  ['set -m; : | : & wait', 1],
  ['(:)', 1],
  ['set -m; (:)', 1],
  ['value=$(:)', 1],
  [': < <(:); wait', 1],
  ['effect', 1],
  ['set -m; effect', 1],
  ['effect | effect', 2],
  ['echo builtin; :; f(){ :; }; f', 0],
] as const) test(`child completion notifications survive every checkpoint: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `n=0; trap '((n+=1))' CHLD; ${body}; echo count "$n"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows.at(-1), ['count', String(count)]);
    assert.equal(effects, body.split('effect').length - 1);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const body of ['effect', '(:)', 'value=$(:)', ': | :', ': & wait'])
  test(`child handlers do not recursively notify themselves: ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
      { name: 'effect', execute: () => ({ exitCode: 0 }) },
    ]);
    const source = `n=0; trap '((n+=1)); ${body}' CHLD; effect; echo "$n"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 600 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1']]);
      assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });

for (const wait of ['wait $!', 'wait -n -p child', 'wait'])
  test(`CHLD preserves ${wait} results and runs before the following command`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
    const source = `trap 'echo child' CHLD; (exit 7) & ${wait}; echo done "$?"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 300 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [['child'], ['done', wait === 'wait' ? '0' : '7']]);
      assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });

for (const body of [
  `(trap 'echo inner' CHLD; echo release; for item in a b c; do :; done)`,
  `value=$(trap 'echo inner' CHLD; echo release; for item in a b c; do :; done)`,
]) test(`a child completion stays with its suspended parent environment: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'block', execute: async () => { await released.promise; return { exitCode: 0 }; } },
    { name: 'echo', execute: context => {
      rows.push([...context.args]); if (context.args[0] === 'release') released.resolve(); return { exitCode: 0 };
    } },
  ]);
  const source = `trap 'echo parent' CHLD; block & ${body}; wait`;
  let execution = new DurableExecution(source, { fs, commands }), queuedInParent = false;
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      const snapshot = execution.snapshot();
      const state = JSON.parse(snapshot);
      if (state.frames.some((frame: { kind: string; saved?: { childSignals: number } }) =>
        (frame.kind === 'subshell' || frame.kind === 'substitution') && frame.saved?.childSignals)) queuedInParent = true;
      execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(queuedInParent, true);
    assert.deepEqual(rows, [['release'], ['parent'], ['parent']]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

for (const body of [
  `(trap '((n+=1))' CHLD; : & wait; echo inner "$n")`,
  `{ trap '((n+=1))' CHLD; effect; echo inner "$n"; } | :`,
]) test(`child shells own their notifications and reset inherited handlers: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: () => ({ exitCode: 0 }) },
  ]);
  const source = `n=0; trap '((n+=1))' CHLD; ${body}; echo outer "$n"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['inner', '1'], ['outer', body.includes('|') ? '2' : '1']]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('queued child handlers preserve completed foreground status and PIPESTATUS', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
  ]);
  const source = `trap 'echo child "$?" "${'${PIPESTATUS[@]}'}"' CHLD; fail; echo done "$?" "${'${PIPESTATUS[@]}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['child', '7', '7'], ['done', '7', '7']]);
  } finally { await fs.destroy(); }
});

test('child notification counts reject forged values and retain command ceilings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap ':' CHLD; : | :`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 4 } });
  try {
    let snapshot = execution.snapshot();
    for (let step = 0; step < 150; step++) {
      await execution.step(); snapshot = execution.snapshot();
      if (JSON.parse(snapshot).childSignals) break;
    }
    assert.ok(JSON.parse(snapshot).childSignals);
    for (const count of [-1, 0.5, '1', null, Number.MAX_SAFE_INTEGER]) {
      const state = JSON.parse(snapshot); state.childSignals = count;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const old = JSON.parse(snapshot); old.version = 146;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { fs, commands }), /snapshot/i);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 1000 } });
    await assert.rejects(execution.run(), /command limit/i);
  } finally { await fs.destroy(); }
});

test('a live pause before a CHLD handler resumes its effect once', async () => {
  const fs = createMemoryFuseFileSystem(), abort = new AbortController();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect CHLD; : & wait`;
  const execution = new DurableExecution(source, { fs, commands, signal: abort.signal });
  const paused = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'trap-enter' && event.signal === 'CHLD') { paused.resolve(); return 'pause'; }
  } });
  const completed = running.then(() => { paused.resolve(); }, () => { paused.resolve(); });
  try {
    await paused.promise; await execution.pause();
    assert.equal(execution.executionState, 'paused'); assert.equal(effects, 0);
    const snapshot = execution.snapshot(); abort.abort(); await completed;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run(); assert.equal(effects, 1); assert.equal(restored.result.exitCode, 0);
  } finally { abort.abort(); await completed; await fs.destroy(); }
});
