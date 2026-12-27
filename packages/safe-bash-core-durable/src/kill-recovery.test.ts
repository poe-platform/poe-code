import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) for (const [name, body, operation, expected, cleanup, gates] of [
  ['TERM', `trap 'echo cleanup "$?"' EXIT; gate`, 'kill -TERM "$!"', 143, [['cleanup', '143']], 1],
  ['KILL', `trap 'echo cleanup "$?"' EXIT; gate`, 'kill -KILL "$!"', 137, [], 1],
  ['fatal after caught', `trap 'echo unexpected' USR1; gate`, 'kill -USR1 "$!"; kill -TERM "$!"', 143, [], 1],
  ['pipeline KILL', 'gate | gate', 'kill -KILL %1', 137, [], 2],
] as const) test(`script ${name} cancels running host commands once (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>();
  const rows: string[][] = []; let starts = 0, aborted = 0, completed = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      starts++; context.signal?.addEventListener('abort', () => { aborted++; }, { once: true });
      await finish.promise; if (!context.signal?.aborted) completed++; return { exitCode: 7 };
    } },
    { name: 'ready', execute: () => ({ exitCode: starts === gates ? 0 : 1 }) },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `{ ${body}; } & until ready; do :; done; ${operation}; wait "$!"`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100 } });
  try {
    for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, expected);
    assert.equal(starts, gates); assert.equal(aborted, gates); assert.equal(completed, 0);
    assert.deepEqual(rows, cleanup); assert.equal(execution.invocations.size, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const restore of [false, true]) for (const signal of ['TERM', 'USR1']) for (const ignored of [false, true])
  test(`script ${signal} ${ignored ? 'ignore' : 'handler'} preserves a running host command (restore=${restore})`, async () => {
    const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>();
    const rows: string[][] = []; let starts = 0, aborted = 0, completed = 0;
    const commands = new CommandRegistry([
      { name: 'gate', execute: async context => {
        starts++; context.signal?.addEventListener('abort', () => { aborted++; }, { once: true });
        await finish.promise; completed++; return { exitCode: 7 };
      } },
      { name: 'ready', execute: () => ({ exitCode: starts ? 0 : 1 }) },
      { name: 'release', execute: () => { assert.equal(completed, 0); assert.deepEqual(rows, []); finish.resolve(); return { exitCode: 0 }; } },
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `{ trap '${ignored ? '' : 'echo handler "$?"'}' ${signal}; gate; } &
      until ready; do :; done; kill -${signal} "$!"; release; wait "$!"; echo waited "$?"`;
    let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100 } });
    try {
      for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(starts, 1); assert.equal(aborted, 0); assert.equal(completed, 1);
      assert.deepEqual(rows, ignored ? [['waited', '7']] : [['handler', '7'], ['waited', '7']]);
      assert.equal(execution.invocations.size, 0); assert.equal(execution.result.stderr.length, 0);
    } finally { finish.resolve(); await fs.destroy(); }
  });

for (const restore of [false, true]) for (const [scope, source, status] of [
  ['subshell', `(trap 'echo unexpected' USR1; gate); echo parent "$?"`, '143'],
  ['substitution', `value=$(trap 'echo unexpected' USR1; gate); echo parent "$?"`, '143'],
  ['pipeline', `: | { trap 'echo unexpected' USR1; gate; }; echo parent "$?"`, '143'],
  ['background', `{ trap 'echo unexpected' USR1; gate; } & wait "$!"; echo parent "$?"`, '143'],
  ['process substitution', `read value < <(trap 'echo unexpected' USR1; gate); echo parent "$?"`, '1'],
] as const) test(`fatal ${scope} exit discards a deferred handler (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(), rows: string[][] = [];
  let sent = false, starts = 0, aborted = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      starts++; context.signal?.addEventListener('abort', () => { aborted++; }, { once: true });
      await finish.promise; return { exitCode: 7 };
    } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 100 } });
  try {
    for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (!sent && event.kind === 'command-started') {
        sent = true; execution.deliverSignal('USR1', event.task ?? '0'); execution.deliverSignal('TERM', event.task ?? '0');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(starts, 1); assert.equal(aborted, 1); assert.deepEqual(rows, [['parent', status]]);
    assert.equal(execution.invocations.size, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const [scope, source, boundary, status] of [
  ['subshell', `(trap 'echo unexpected' USR1; exit 7); echo parent "$?"`, 'subshell-leave', '7'],
  ['substitution', `value=$(trap 'echo unexpected' USR1; exit 7); echo parent "$?"`, 'substitution-leave', '7'],
  ['pipeline', `: | { trap 'echo unexpected' USR1; exit 7; }; echo parent "$?"`, 'pipeline-stage-leave', '7'],
  ['background', `{ trap 'echo unexpected' USR1; exit 7; } & wait "$!"; echo parent "$?"`, 'background-leave', '7'],
  ['process substitution', `read value < <(trap 'echo unexpected' USR1; exit 7); echo parent "$?"`, 'process-substitution-leave', '1'],
] as const) test(`a queued signal cannot restart a completed ${scope} during restored cleanup`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let step = 0; step < 1000 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (!sent && event.kind === boundary && (event.kind !== 'pipeline-stage-leave' || event.index === 1)) {
        sent = true; execution.deliverSignal('USR1', event.task ?? '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['parent', status]]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
