import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash recordings use process IDs; the durable shell exposes stable task IDs.
for (const restore of [false, true]) for (const detached of [false, true]) {
  test(`lastpipe producers remain visible to jobs (${detached ? 'after return' : 'inside final stage'}, restore=${restore})`, async () => {
    const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'gate', execute: async () => { await release.promise; return { exitCode: 3 }; } },
      { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const inspect = 'jobs -l; jobs -p; jobs %+; record marker "$?"; wait; wait -n; record next "$?"; jobs -l; release; wait %1; record waited "$?"';
    const source = `shopt -s lastpipe; ${detached ? `f() { gate | return 7; }; f; ${inspect}` : `gate | { ${inspect}; }`}; jobs -l`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [['marker', '1'], ['next', '127'], ['waited', '3']]);
      assert.equal(new TextDecoder().decode(execution.result.stdout), "[1]  3 Running                 gate\n3\n[1]  3 Running                 gate\n");
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'jobs: %+: no such job\n');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { release.resolve(); await fs.destroy(); }
  });
}

for (const pipefail of [false, true]) test(`lastpipe explicit waits retain all producer statuses (pipefail=${pipefail})`, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { await release.promise; return { exitCode: Number(context.args[0]) }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `shopt -s lastpipe; ${pipefail ? 'set -o pipefail;' : ''} f() { gate 3 | gate 0 | return 7; }; f; jobs -l; release; wait %1; record "$?"; jobs -l`;
  let execution = new DurableExecution(source, { fs, commands });
  let checked = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (!checked && state.detachedPipelines.length && state.jobs.length) {
        checked = true;
        for (const edit of ['identity', 'stages', 'source', 'controlled', 'marker', 'mode', 'status']) {
          const invalid = JSON.parse(snapshot), job = invalid.jobs[0];
          if (edit === 'identity') job.id = '999';
          else if (edit === 'stages') job.processes.pop();
          else if (edit === 'source') job.script = 0;
          else if (edit === 'controlled') job.controlled = true;
          else if (edit === 'marker') invalid.currentJob = invalid.previousJob = job.id;
          else if (edit === 'mode') job.lastpipe = false;
          else { job.status = 0; job.completed = state.sequence; }
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), TypeError, edit);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true);
    assert.deepEqual(rows, [[pipefail ? '3' : '0']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "[1]  3 Running                 gate 3\n     4                       | gate 0\n");
    assert.equal(execution.result.stderr.length, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

test('lastpipe producer job signals survive enabling monitor mode and losing the first stage', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { context.signal!.addEventListener('abort', () => release.resolve(), { once: true }); await release.promise; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'shopt -s lastpipe; f() { : | gate | return 7; }; f; set -m; kill -STOP %1; jobs -s; kill -CONT %1; kill -TERM %1; wait %1; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['143']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]   Stopped                 : | gate\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

test('lastpipe rechecks job capacity after a signal starts a job during stage admission', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "shopt -s lastpipe; trap ': &' USR1; : | :";
  let execution = new DurableExecution(source, { fs, commands, limits: { maxJobs: 1 } });
  let sent = false;
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (!sent && event.kind === 'pipeline-stage-enter' && event.index === 1) { execution.deliverSignal('USR1'); sent = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Job limit exceeded/);
    assert.equal(sent, true);
  } finally { await fs.destroy(); }
});

test('lastpipe producer receipts retain their owning shell during command substitution', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 3 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'shopt -s lastpipe; f() { gate | return 7; }; f; record "$(jobs -p)"; record "$(release; wait %1)"; wait %1; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [["3"],[""],["3"]]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { release.resolve(); await fs.destroy(); }
});
