import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const wait of ['wait -p selected "$!"', 'wait -n -p selected "$!"', 'wait -n -p selected']) test('monitor waiting preserves stopped children: ' + wait, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  let child = '', calls = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { execution.deliverSignal('CONT', child); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; gate & ' + wait + '; record "$?" "${selected-unset}"; resume; wait -f "$!"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.deepEqual(rows, [wait.includes('-n') ? ['127', 'unset'] : ['147', child], ['7']]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

test('wait -f holds a stopped child until it terminates under monitor mode', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), release = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } }]);
  const source = 'set -m; gate & wait -f "$!"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal }), child = '';
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      const saved = JSON.parse(execution.snapshot()) as Snapshot, frame = saved.frames.at(-1);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (frame?.kind === 'wait' && frame.phase === 'wait') break;
    }
    let advanced = false; const pending = execution.step().then(event => { advanced = true; return event; });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(advanced, false);
    execution.deliverSignal('CONT', child); release.resolve(); await pending;
    await execution.run(); assert.equal(execution.result.exitCode, 7);
  } finally { controller.abort(); release.resolve(); await fs.destroy(); }
});

test('bare monitor wait reports stopped jobs without retiring their selectors', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [], children: string[] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { for (const id of children) execution.deliverSignal('CONT', id); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; gate & gate & wait; record "$?"; jobs -s; resume; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { children.push(event.child); execution.deliverSignal('STOP', event.child); }
      const saved = JSON.parse(execution.snapshot()) as Snapshot, frame = saved.frames.at(-1);
      if (frame?.kind === 'wait' && frame.all && frame.index > 0) {
        frame.index = Number(saved.nextTask);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]-  Stopped                 gate\n[2]+  Stopped                 gate\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "wait: warning: job 1[3] stopped\nwait: warning: job 2[4] stopped\n");
  } finally { release.resolve(); await fs.destroy(); }
});

test('monitor options inherit and local option saves restore them across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set -m; (set +m); f(){ local -; set +o monitor; }; f; record "$(shopt -po monitor)"; shopt -u -o monitor; shopt -po monitor';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['set -o monitor']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set +o monitor\n');
  } finally { await fs.destroy(); }
});

for (const first of [0, 7, 128, 129, 255, 'kill'] as const) for (const operand of ['"$!"', '%1']) test('stopped pipeline wait retains the first-stage status: ' + first + ' ' + operand, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let stopped = '';
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { if (first === 'kill') assert.fail('Killed stage ran'); return { exitCode: first }; } },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { execution.deliverSignal('CONT', stopped); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; left | right & wait -p selected ' + operand + '; record "$?" "${selected-unset}"; resume; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (first === 'kill' && event.kind === 'before-dispatch' && event.args[0] === 'left') execution.deliverSignal('KILL', event.task);
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'right') { stopped = event.task!; execution.deliverSignal('STOP', stopped); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    const numeric = operand !== '%1';
    const expected = first === 'kill' ? 128 : first <= 128 ? first + 128 : numeric ? 127 : first === 129 ? 2 : 1;
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 8);
    assert.deepEqual(rows, [[String(expected), numeric && first !== 'kill' && first > 128 ? 'unset' : stopped]]);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test('a stopped wait result survives pipeline continuation during an array PID assignment: ' + restore, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped: string[] = [], finished = Promise.withResolvers<void>();
  let calls = 0, recovered = false;
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { calls++; return { exitCode: 7 }; } },
    { name: 'right', execute: () => { calls++; return { exitCode: 8 }; } },
    { name: 'advance', execute: async context => {
      for (const id of stopped) execution.deliverSignal('CONT', id);
      await finished.promise; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 };
    } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; left | right & wait -p \'selected[$(advance)]\' "$!"; record "$?" "${selected[0]}"; wait "$!"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && ['left', 'right'].includes(String(event.args[0])) && !stopped.includes(event.task!)) {
        stopped.push(event.task!); execution.deliverSignal('STOP', event.task);
      }
      if (event.kind === 'background-leave') finished.resolve();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (restore || saved.frames.some(frame => frame.kind === 'wait' && frame.result?.stopped) && saved.jobs.some(job => job.processes?.[0]?.status !== null)) {
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); recovered = true;
      }
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.equal(recovered, true);
    assert.deepEqual(rows, [["147","5"],["8"]]);
  } finally { finished.resolve(); await fs.destroy(); }
});

for (const forced of [false, true]) test('stopped job-selector waits warn once across recovery: ' + forced, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'child', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; child & wait ' + (forced ? '-f ' : '') + '%1; record "$?"';
  let execution = new DurableExecution(source, { fs, commands }), child = '', warned = false, continued = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      const frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'wait' && !continued) {
        warned = new TextDecoder().decode(execution.result.stderr).includes('wait_for_job');
        if (forced) { execution.deliverSignal('CONT', child); continued = true; }
      }
      if (!forced && rows.length && !continued) { execution.deliverSignal('CONT', child); continued = true; }
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(warned, true);
    assert.deepEqual(rows, [[forced ? '7' : '147']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'warning: wait_for_job: job 1 is stopped\n');
  } finally { await fs.destroy(); }
});

for (const wait of ['wait "$!"', 'wait', 'wait -n']) test('a known stopped job remains observable after disabling monitor mode: ' + wait, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'child', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; child & wait "$!"; record "$?"; set +m; ' + wait + '; record "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal }), child = '';
  const running = (async () => {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(rows, [['147'], [wait === 'wait' ? '0' : wait.includes('-n') ? '127' : '147']]);
  } finally { execution.deliverSignal('CONT', child); await running; controller.abort(); await fs.destroy(); }
});

for (const scope of ['root', 'subshell', 'substitution', 'pipeline']) test('stopped wait status 256 is reduced only when leaving a process scope: ' + scope, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'left', execute: () => ({ exitCode: 128 }) },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'sink', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const body = 'set -m; trap \'record "$?"\' EXIT; left | right & wait "$!"';
  const source = scope === 'root' ? body : scope === 'subshell' ? '(' + body + '); record "$?"' : scope === 'substitution' ? 'value=$(' + body + '); record "$?"' : '{ ' + body + '; } | sink; record "$?"';
  let execution = new DurableExecution(source, { fs, commands }), stopped = '', observed = false;
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'right') { stopped = event.task!; execution.deliverSignal('STOP', stopped); }
      if (!observed && event.kind === 'after-command' && event.exitCode === 256) { observed = true; execution.deliverSignal('CONT', stopped); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(observed, true);
    assert.deepEqual(rows, scope === 'root' ? [['256']] : [['256'], ['0']]);
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('stopped wait observations reject forged signal provenance and force flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([
    { name: 'left', execute: () => ({ exitCode: 7 }) },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
  ]);
  const source = 'set -m; left | right & wait -p selected "$!"';
  let execution = new DurableExecution(source, { fs, commands }), stopped = '', reached = false;
  try {
    for (let count = 0; count < 250; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'right') { stopped = event.task!; execution.deliverSignal('STOP', stopped); }
      const saved = JSON.parse(execution.snapshot()) as Snapshot, frame = saved.frames.at(-1);
      if (frame?.kind !== 'wait' || !frame.result?.stopped) continue;
      reached = true;
      for (const mutation of ['signal', 'force', 'status', 'stop', 'monitor']) {
        const forged = structuredClone(saved), pending = forged.frames.at(-1);
        assert.equal(pending?.kind, 'wait'); if (pending?.kind !== 'wait') throw new Error('Missing wait frame');
        if (mutation === 'signal') pending.result!.processes![0]!.signal = 'KILL';
        if (mutation === 'force') pending.force = true;
        if (mutation === 'status') pending.status = 147;
        if (mutation === 'stop') Object.assign(pending.result!.stopped!, { signal: 'CONT' });
        if (mutation === 'monitor') Object.assign(forged, { monitor: 1 });
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i, mutation);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      execution.deliverSignal('CONT', stopped); await execution.run(); break;
    }
    assert.equal(reached, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
