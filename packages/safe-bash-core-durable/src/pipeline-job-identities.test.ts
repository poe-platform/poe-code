import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const pipefail of [false, true]) test('background pipeline stage identities retain aggregate waits and numeric publication, pipefail=' + pipefail, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
    const rows: string[][] = []; let left = 0, right = 0;
    const commands = new CommandRegistry([
      { name: 'left', execute: async () => { left++; await released.promise; return { exitCode: 7 }; } },
      { name: 'right', execute: async () => { right++; await released.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'printf', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = (pipefail ? 'set -o pipefail; ' : '') + 'left | right & last=$!; first=$(jobs -p); printf "$first" "$last"; jobs -l; release; wait -p chosen "$first"; printf "$?" "$chosen"; wait "$last"; printf "$?"';
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(left, 1); assert.equal(right, 1);
      assert.equal(rows.length, 3); const [leader, last] = rows[0]!;
      assert.ok(leader); assert.ok(last); assert.notEqual(leader, last);
      assert.deepEqual(rows.slice(1), [[pipefail ? '7' : '0', leader], [pipefail ? '7' : '0']]);
      assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+ ' + leader + ' Running                 left\n     ' + last + '                       | right &\n');
      assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
    } finally { released.resolve(); await fs.destroy(); }
  }
});

test('interrupting a background pipeline before stage launch preserves all reserved identities', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, interrupted = false;
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { calls++; return { exitCode: 0 }; } },
    { name: 'right', execute: () => { calls++; return { exitCode: 0 }; } },
  ]);
  const source = 'left | right & wait "$!"; jobs -l %1; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started' && !interrupted) { interrupted = true; execution.deliverSignal('TERM', event.child); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(interrupted, true); assert.equal(calls, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "[1]+ 4 Exit 143                left\n     5                       | right\n");
    assert.equal(execution.result.exitCode, 143); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('pipeline stage receipts reject forged identities and completion before dispatch', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'left', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'right', execute: async () => { await released.promise; return { exitCode: 0 }; } },
  ]);
  const source = 'left | right & wait';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 150; count++) {
      const event = await execution.step(); if (event.kind === 'before-invocation') { saved = JSON.parse(execution.snapshot()) as Snapshot; break; }
    }
    assert.ok(saved);
    for (const mutate of [
      (state: Snapshot) => { state.jobs[0]!.processes![0]!.status = 7; },
      (state: Snapshot) => { state.jobs[0]!.processes!.reverse(); },
      (state: Snapshot) => { state.jobs[0]!.processes![0]!.id = state.jobs[0]!.id; },
      (state: Snapshot) => { state.jobs[0]!.processes!.pop(); },
    ]) {
      const invalid = structuredClone(saved); mutate(invalid);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
  } finally { released.resolve(); await execution.run(); await fs.destroy(); }
});

const waitFixtures = [
  { command: 'wait -p chosen %1; printf "$?" "$chosen"', published: 'last', hidden: false },
  { command: 'wait -p "chosen[0]" "$first"; printf "$?" "${chosen[0]}"', published: 'first', hidden: false },
  { command: 'wait -n -p chosen "$first"; printf "$?" "$chosen"', published: 'last', hidden: true },
  { command: 'wait "$last"; jobs %1 >&-; printf "$?"', published: null, hidden: true },
];
for (const fixture of waitFixtures) test('pipeline waits preserve selected stage identity: ' + fixture.command, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'left', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'right', execute: async () => { await released.promise; return { exitCode: 3 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
    { name: 'printf', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'left | right & last=$!; first=$(jobs -p); printf "$first" "$last"; release; ' + fixture.command + '; wait "$first"; printf "$?"; wait "$last"; printf "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); const [leader, last] = rows[0]!;
    assert.notEqual(leader, last);
    assert.deepEqual(rows.slice(1), [fixture.published === null ? ['0'] : ['3', fixture.published === 'first' ? leader : last], [fixture.hidden ? '127' : '3'], ['3']]);
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.hidden ? 'wait: pid ' + leader + ' is not a child of this shell\n' : '');
  } finally { released.resolve(); await fs.destroy(); }
});

for (const wait of ['wait %1', 'wait', 'wait "$!"']) test('inherited pipeline stage listings retain private observations: ' + wait, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(); let calls = 0;
  const commands = new CommandRegistry([
    { name: 'left', execute: async () => { calls++; await released.promise; return { exitCode: 7 }; } },
    { name: 'right', execute: async () => { calls++; await released.promise; return { exitCode: 0 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
    { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + '\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'left | right & value=$(' + wait + '; jobs -l %1); printf "$value"; jobs -l | copy; release; wait';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    const running = '[1]+ 4 Running                 left\n     5                       | right &\n';
    const completed = '[1]+ 4 Done                    left\n     5                       | right\n';
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), (wait === 'wait "$!"' ? running : completed) + running);
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

for (const pipe of ['|', '|&']) test('long pipeline listings preserve individual stage completions: ' + pipe, async () => {
  const fs = createMemoryFuseFileSystem(), left = Promise.withResolvers<void>(), right = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'left', execute: async () => { await left.promise; return { exitCode: 7 }; } },
    { name: 'right', execute: async () => { await right.promise; return { exitCode: 3 }; } },
    { name: 'releaseLeft', execute: () => { left.resolve(); return { exitCode: 0 }; } },
    { name: 'releaseRight', execute: () => { right.resolve(); return { exitCode: 0 }; } },
    { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
  ]);
  const source = 'left ' + pipe + ' right & releaseLeft; settle; jobs -l; releaseRight; wait "$!"; jobs -l %1; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'pipeline-stage-leave' && event.index === 0) settled.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    const producer = pipe === '|&' ? 'left 2>&1' : 'left';
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 3);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+ 4 Running                 ' + producer + '\n     5 Running                 | right &\n[1]+ 4 Exit 7                  ' + producer + '\n     5 Exit 3                  | right\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { left.resolve(); right.resolve(); settled.resolve(); await fs.destroy(); }
});
