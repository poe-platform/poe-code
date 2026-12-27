import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  { source: 'bg; record "$?"', rows: [['1']], error: 'bg: no job control\n' },
  { source: 'set -m; bg; record "$?"; bg 1; record "$?"', rows: [['1'], ['1']], error: 'bg: current: no such job\nbg: 1: no such job\n' },
  { source: 'set -m; bg -x; record "$?"; bg --foo; record "$?"', rows: [['2'], ['2']], error: 'bg: -x: invalid option\nusage: bg [job_spec ...]\nbg: --: invalid option\nusage: bg [job_spec ...]\n' },
  { source: 'gate & set -m; bg %1; record "$?"; release; wait', rows: [['1']], error: 'bg: job 1 started without job control\n' },
  { source: 'set -m; gate & bg; record "$?"; release; wait', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; gate & bg %9 1; record "$?"; bg 1 %9; record "$?"; release; wait', rows: [['1'], ['1']], error: 'bg: %9: no such job\nbg: job 1 already in background\nbg: job 1 already in background\nbg: %9: no such job\n' },
  { source: 'set -m; (gate & bg; record "$?"; release; wait)', rows: [['1']], error: 'bg: no job control\n' },
  { source: 'set -m; (gate & set -m; bg; record "$?"; release; wait)', rows: [['1']], error: 'bg: job 1 started without job control\n' },
  { source: 'set -m; (set -m; gate & bg; record "$?"; release; wait)', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; value=$(gate & bg; record "$?"; release; wait)', rows: [['1']], error: 'bg: no current jobs\n' },
  { source: 'set -m; (f(){ local -; :; }; f; gate & bg; record "$?"; release; wait)', rows: [['1']], error: 'bg: no job control\n' },
  { source: 'set -m; (f(){ local -; set +m; }; f; gate & bg; record "$?"; release; wait)', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; (f(){ local -; set +m; return; }; f; gate & bg; record "$?"; release; wait)', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; (shopt -so monitor; gate & bg; record "$?"; release; wait)', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; gate & release; wait "$!"; bg %1; record "$?"', rows: [['1']], error: 'bg: job has terminated\n' },
  { source: 'set -m; gate one & gate two & bg %gate; record "$?"; release; wait', rows: [['1']], error: 'bg: gate: ambiguous job spec\n' },
  { source: 'set -m; gate one & bg %?one; record "$?"; release; wait', rows: [['0']], error: 'bg: job 1 already in background\n' },
  { source: 'set -m; gate & set +m; bg -x; record "$?"; release; wait', rows: [['1']], error: 'bg: no job control\n' },
  { source: 'set -m; { gate & bg; record "$?"; release; wait; } & wait', rows: [['1']], error: 'bg: no job control\n' },
  { source: 'set -m; { gate & bg; record "$?"; release; wait; } | :', rows: [['1']], error: 'bg: no job control\n' },
];
for (const fixture of fixtures) test('bg preserves shell control and selection across recovery: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, fixture.rows);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.error);
  } finally { release.resolve(); await fs.destroy(); }
});

test('bg rejects forged resume state and retained launch-control flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'child', execute: () => ({ exitCode: 7 }) }]);
  const source = 'set -m; child & wait "$!"; bg';
  let execution = new DurableExecution(source, { fs, commands }), child = '', reached = false;
  try {
    for (let count = 0; count < 250; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind !== 'before-job-resume') continue;
      reached = true; const snapshot = execution.snapshot();
      for (const mutation of ['selected', 'index', 'phase', 'status', 'controlled', 'jobControl', 'monitor']) {
        const saved = JSON.parse(snapshot) as Snapshot, frame = saved.frames.at(-1);
        assert.equal(frame?.kind, 'bg'); if (frame?.kind !== 'bg') throw new Error('Missing bg frame');
        if (mutation === 'selected') frame.selected = String(saved.nextTask);
        if (mutation === 'index') frame.index = 1;
        if (mutation === 'phase') frame.phase = 'select';
        if (mutation === 'status') Object.assign(frame, { status: '0' });
        if (mutation === 'controlled') saved.jobs[0]!.controlled = false;
        if (mutation === 'jobControl') Object.assign(saved, { jobControl: 1 });
        if (mutation === 'monitor') saved.monitor = false;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i, mutation);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands }); await execution.run(); break;
    }
    assert.equal(reached, true); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+ child &\n');
  } finally { await fs.destroy(); }
});

test('bg retains output backpressure before resuming a stopped child', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, child = '', continued = false, writes = 0;
  const commands = new CommandRegistry([
    { name: 'child', execute: () => { calls++; return { exitCode: 7 }; } },
    { name: 'sink', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = '{ set -m; child & wait "$!"; bg; wait "$!"; } | sink';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 750 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'before-shell-write') { writes++; assert.equal(calls, 0); }
      if (event.kind === 'before-job-resume') { assert.equal(calls, 0); continued = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(continued, true); assert.ok(writes > 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+ child &\n');
  } finally { await fs.destroy(); }
});

for (const redirect of ['', ' >&-']) for (const pipeline of [false, true]) test('bg continues a stopped job once and updates the asynchronous PID: ' + pipeline + redirect, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped: string[] = [];
  let calls = 0, resumed = 0;
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { calls++; return { exitCode: 7 }; } },
    { name: 'right', execute: () => { calls++; return { exitCode: 8 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; ' + (pipeline ? 'left | right' : 'left') + ' & last=$!; wait "$last"; bg' + redirect + '; record "$?" "$!"; wait "$last"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && ['left', 'right'].includes(String(event.args[0])) && !stopped.includes(event.task!)) { stopped.push(event.task!); execution.deliverSignal('STOP', event.task); }
      if (event.kind === 'after-command' && event.exitCode === 127) for (const task of stopped) execution.deliverSignal('CONT', task);
      if (event.kind === 'signal' && event.signal === 'CONT') resumed++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, pipeline ? 2 : 1);
    assert.deepEqual(rows, [['0', pipeline ? '4' : '3'], [pipeline ? '8' : '7']]);
    assert.ok(resumed >= stopped.length);
    assert.equal(new TextDecoder().decode(execution.result.stdout), redirect ? '' : '[1]+ ' + (pipeline ? 'left | right' : 'left') + ' &\n');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).monitor, true);
  } finally { await fs.destroy(); }
});

test('bg checkpoints between distinct job resumptions', async () => {
  const fs = createMemoryFuseFileSystem(), children: string[] = [];
  let calls = 0, between = false;
  const commands = new CommandRegistry([{ name: 'child', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'set -m; child one & wait "$!"; child two & wait "$!"; bg %1 %2; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { children.push(event.child); execution.deliverSignal('STOP', event.child); }
      const saved = JSON.parse(execution.snapshot()) as Snapshot, frame = saved.frames.at(-1);
      if (event.kind === 'before-bg' && frame?.kind === 'bg' && frame.index === 1) {
        between = true; assert.equal(saved.tasks[children[1]!]!.stopped, 'STOP');
        assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]- child one &\n');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.equal(between, true);
  } finally { await fs.destroy(); }
});

for (const controlled of [false, true]) test('bg continues descendants in its process group and preserves separate jobs: ' + controlled, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, outer = '', nested = '', checked = false;
  const commands = new CommandRegistry([{ name: 'child', execute: () => { calls++; return { exitCode: 7 }; } }]);
  const source = 'set -m; { set ' + (controlled ? '-m' : '+m') + '; child & wait -f "$!"; } & wait "$!"; bg %1; wait -f "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') {
        if (!outer) outer = event.child;
        else { nested = event.child; execution.deliverSignal('STOP', nested); }
      }
      if (event.kind === 'signal' && event.signal === 'STOP' && event.task === nested) execution.deliverSignal('STOP', outer);
      if (event.kind === 'signal' && event.signal === 'CONT' && event.task === outer) {
        const saved = JSON.parse(execution.snapshot()) as Snapshot;
        assert.equal(saved.tasks[nested]?.stopped, controlled ? 'STOP' : undefined); checked = true;
        if (controlled) execution.deliverSignal('CONT', nested);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(checked, true);
    assert.equal(execution.result.exitCode, 7);
  } finally { await fs.destroy(); }
});

test('bg reports the launch directory after the controlling shell changes directory', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/home', '/home/start', '/elsewhere']) await mkdirFusePath(fs, path);
  const commands = new CommandRegistry([{ name: 'child', execute: () => ({ exitCode: 7 }) }]);
  const source = 'set -m; cd /home/start; child & wait "$!"; cd /elsewhere; bg; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands, env: { HOME: '/home' } });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') execution.deliverSignal('STOP', event.child);
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+ child &\t(wd: ~/start)\n');
  } finally { await fs.destroy(); }
});
