import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const fixture of [
  { source: 'fg; record "$?"', rows: [['1']], stderr: 'fg: no job control\n' },
  { source: 'set -m; fg; record "$?"; fg 1; record "$?"', rows: [['1'], ['1']], stderr: 'fg: current: no such job\nfg: 1: no such job\n' },
  { source: 'set -m; fg -x; record "$?"; fg --foo; record "$?"', rows: [['2'], ['2']], stderr: 'fg: -x: invalid option\nusage: fg [job_spec]\nfg: --: invalid option\nusage: fg [job_spec]\n' },
  { source: 'fg --help >&-; record "$?"; bg --help >&-; record "$?"', rows: [['2'], ['2']], stderr: '' },
]) test('foreground job selection: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, fixture.rows);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const pipeline of [false, true]) test('fg waits for the selected job and consumes its completed receipt: ' + pipeline, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), controller = new AbortController(), rows: string[][] = [];
  let calls = 0, entered = false, left = false;
  const commands = new CommandRegistry([
    { name: 'child', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'tail', execute: async () => { calls++; await release.promise; return { exitCode: 8 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; child' + (pipeline ? ' | tail' : '') + ' & last=$!; fg %1 ignored; record "$?" "$!"; wait "$last"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = (async () => {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') { entered = true; release.resolve(); }
      if (event.kind === 'foreground-leave') left = true;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(entered, true); await running; assert.equal(left, true); assert.equal(calls, pipeline ? 2 : 1);
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[pipeline ? '8' : '7', pipeline ? '5' : '3'], ['127']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), pipeline ? 'child | tail\n' : 'child\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'wait: pid ' + (pipeline ? '5' : '3') + ' is not a child of this shell\n');
  } finally { release.resolve(); controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('fg returns a new stop and leaves the job available to bg', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped = new Set<string>(), controller = new AbortController();
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'first', execute: () => { calls++; return { exitCode: 0 }; } },
    { name: 'second', execute: () => { calls++; return { exitCode: 9 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'child(){ first; second; }; set -m; child & wait "$!"; fg; record "$?"; bg; wait "$!"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = (async () => {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && ['first', 'second'].includes(String(event.args[0])) && !stopped.has(String(event.args[0]))) {
        stopped.add(String(event.args[0])); execution.deliverSignal(event.args[0] === 'first' ? 'TSTP' : 'TTIN', event.task);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(execution.executionState, 'finished'); await running;
    assert.equal(calls, 2); assert.deepEqual(rows, [['149'], ['9']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'child\n[1]+ child &\n');
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('KILL of a shell waiting in fg cancels its selected invocation', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), release = Promise.withResolvers<void>();
  let calls = 0, aborted = 0, entered = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    calls++; context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 7 };
  } }]);
  const source = 'set -m; gate & fg';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'foreground-enter') { entered = true; execution.deliverSignal('KILL', '0'); }
  } });
  try {
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(entered, true);
    assert.equal(execution.executionState, 'finished'); await running;
    assert.equal(execution.result.exitCode, 137); assert.equal(calls, 1); assert.equal(aborted, 1);
    DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  } finally { release.resolve(); controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) for (const pipeline of [false, true]) test('foreground cancellation restores at every unwind boundary: ' + signal + '/' + pipeline, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), releases: (() => void)[] = [], rows: string[][] = [];
  let calls = 0, aborted = 0, entered = false, sent = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
      context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
      await release.promise; return { exitCode: 7 };
    } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'f(){ trap \'record cleanup "$?"\' EXIT; gate; }; set -m; f' + (pipeline ? ' | f' : '') + ' & fg';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 900 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') entered = true;
      if (entered && calls === (pipeline ? 2 : 1) && !sent) { sent = true; execution.deliverSignal(signal, '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(sent, true); assert.equal(aborted, pipeline ? 2 : 1);
    assert.equal(execution.result.exitCode, signal === 'KILL' ? 137 : 143);
    assert.deepEqual(rows, signal === 'KILL' ? [] : Array.from({ length: pipeline ? 2 : 1 }, () => ['cleanup', '143']));
  } finally { controller.abort(); for (const release of releases) release(); await fs.destroy(); }
});

test('fg defers a caught parent signal until its job settles', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), controller = new AbortController(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'record trapped "$?"\' USR1; set -m; gate & fg; record after "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal }), entered = false;
  const running = (async () => {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') { entered = true; execution.deliverSignal('USR1', '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(entered, true); assert.deepEqual(rows, []);
    release.resolve(); await running; assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['trapped', '7'], ['after', '7']]);
  } finally { release.resolve(); controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('fg rejects forged foreground ownership and cancellation checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } }]);
  const source = 'set -m; gate | gate & fg';
  let execution = new DurableExecution(source, { fs, commands }), entered = false;
  try {
    for (let count = 0; count < 200; count++) if ((await execution.step()).kind === 'foreground-enter') { entered = true; break; }
    assert.equal(entered, true); const snapshot = execution.snapshot();
    for (const mutation of ['selected', 'cancelling', 'background', 'index', 'resume', 'phase']) {
      const saved = JSON.parse(snapshot) as Snapshot, frame = saved.frames.at(-1);
      assert.equal(frame?.kind, 'fg'); if (frame?.kind !== 'fg') throw new Error('Missing fg frame');
      if (mutation === 'selected') frame.selected = saved.jobs[0]!.processes![0]!.id;
      if (mutation === 'cancelling') frame.cancelling = true;
      if (mutation === 'background') frame.background = true;
      if (mutation === 'index') frame.index = 0;
      if (mutation === 'resume') Object.assign(frame, { resume: 'yes' });
      if (mutation === 'phase') frame.phase = 'finish';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); release.resolve(); await execution.run();
    assert.equal(execution.result.exitCode, 7);
  } finally { release.resolve(); await fs.destroy(); }
});

test('fg retains foreground ownership beneath a root EXIT-handler substitution', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { context.signal!.addEventListener('abort', () => release.resolve(), { once: true }); await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'saved=$(record root "$?")\' EXIT; set -m; gate & fg';
  let execution = new DurableExecution(source, { fs, commands }), entered = false;
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') { entered = true; execution.deliverSignal('TERM', '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(entered, true); assert.equal(execution.result.exitCode, 143);
    assert.deepEqual(rows, [['root', '143']]);
  } finally { release.resolve(); await fs.destroy(); }
});

test('fg handles a final quoted ampersand as background continuation', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; gate & fg %1 "&"; record "$?" "$!"; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); assert.notEqual(event.kind, 'foreground-enter');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [["0","3"]]);
    assert.equal(execution.result.exitCode, 7); assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'fg: job 1 already in background\n');
  } finally { release.resolve(); await fs.destroy(); }
});

test('fg retains a job that completes while its announcement is under backpressure', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  let calls = 0, buffered = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'sink', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = '{ set -m; gate & fg; record "$?"; } | sink';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-shell-write') { buffered = true; release.resolve(); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(buffered, true); assert.equal(calls, 1);
    assert.deepEqual(rows, [['7']]); assert.equal(new TextDecoder().decode(execution.result.stdout), 'gate\n');
  } finally { release.resolve(); await fs.destroy(); }
});

test('foreground cancellation leaves an independent nested job running', async () => {
  const fs = createMemoryFuseFileSystem(), releases: (() => void)[] = [];
  let calls = 0, independentAborted = false, foregroundAborted = false, entered = false, sent = false, drained = false;
  const commands = new CommandRegistry(['independent', 'gate'].map(name => ({ name, execute: async context => {
    calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
    context.signal!.addEventListener('abort', () => { if (name === 'gate') foregroundAborted = true; else independentAborted = true; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 7 };
  } })));
  const source = 'outer(){ set -m; independent & gate; }; set -m; outer & fg';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') entered = true;
      if (entered && calls === 2 && !sent) { sent = true; execution.deliverSignal('KILL', '0'); }
      if (event.kind === 'foreground-finished') { drained = true; assert.equal(independentAborted, false); for (const release of releases) release(); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(foregroundAborted, true); assert.equal(independentAborted, false); assert.equal(drained, true);
    assert.equal(execution.result.exitCode, 137);
  } finally { for (const release of releases) release(); await fs.destroy(); }
});

test('KILL escalates foreground TERM cleanup during a child EXIT handler across restore', async () => {
  const fs = createMemoryFuseFileSystem(), releases: (() => void)[] = [];
  let calls = 0, aborted = 0, entered = false, terminated = false, killed = false;
  const commands = new CommandRegistry(['gate', 'cleanup'].map(name => ({ name, execute: async context => {
    calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
    context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 0 };
  } })));
  const source = 'child(){ trap cleanup EXIT; gate; }; set -m; child & fg';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'foreground-enter') entered = true;
      if (entered && calls >= 1 && !terminated) { terminated = true; execution.deliverSignal('TERM', '0'); }
      if (calls === 2 && !killed) { killed = true; execution.deliverSignal('KILL', '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(killed, true); assert.equal(calls, 2); assert.equal(aborted, 2);
    assert.equal(execution.result.exitCode, 137);
  } finally { for (const release of releases) release(); await fs.destroy(); }
});
