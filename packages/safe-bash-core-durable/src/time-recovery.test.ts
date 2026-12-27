import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const portable of [false, true]) test(`elapsed timing survives restoration and excludes report pauses, portable=${portable}`, async context => {
  let now = 1000000, calls = 0;
  context.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([
    { name: 'advance', execute: () => { calls++; now += 1234; return { exitCode: 7 }; } },
  ]);
  const source = `TIMEFORMAT='%R/%0R/%1R/%2R/%9R/%lR/%U/%S/%P/%%'; time ${portable ? '-p ' : ''}advance`;
  let execution = new DurableExecution(source, { fs, commands }), started = false, reported = false;
  try {
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-time') { started = true; now += 30000; }
      if (event.kind === 'before-time-report') { reported = true; now += 60000; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(started && reported); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stderr), portable ? 'real 1.23\nuser 0.00\nsys 0.00\n' : '1.234/1/1.2/1.23/1.234/0m1.234s/0.000/0.000/0.00/%\n');
  } finally { await fs.destroy(); }
});

test('a report-boundary signal selects the current format while retaining measured elapsed time', async context => {
  let now = 1000000;
  context.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'TIMEFORMAT=original; trap \'TIMEFORMAT="changed %R"\' USR1; time :';
  let execution = new DurableExecution(source, { fs, commands }), reported = false;
  try {
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-time-report') { reported = true; now += 60000; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(reported);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'changed 0.000\n');
  } finally { await fs.destroy(); }
});

test('timing output crosses bounded pipes without repeated reports', async context => {
  context.mock.method(Date, 'now', () => 1000000);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'TIMEFORMAT=elapsed; { time printf "body\\n"; } 2>&1 | { read -r a; read -r b; printf "%s:%s" "$a" "$b"; }';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), reports = 0;
  try {
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(); if (event.kind === 'before-time-report') reports++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reports, 1); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'body:elapsed');
  } finally { await fs.destroy(); }
});

test('timing checkpoints reject malformed clocks and unfinished report values', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'TIMEFORMAT=elapsed; time :';
  let execution = new DurableExecution(source, { fs, commands });
  const phases = new Set<string>();
  try {
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      const index = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'time');
      if (index >= 0) {
        const frame = saved.frames[index]; phases.add(frame.phase);
        for (const [field, invalid] of [['startedAt', -1], ['elapsed', -1], ['status', 258], ['phase', 'unknown'], ['suppressed', false], ['suppressed', true]]) {
          const changed = structuredClone(saved); changed.frames[index][field as string] = invalid;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
        }
        if (frame.phase === 'start' || frame.phase === 'body') {
          const changed = structuredClone(saved); changed.frames[index].elapsed = 0;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished');
    for (const phase of ['enter', 'start', 'body', 'report']) assert.ok(phases.has(phase), phase);
  } finally { await fs.destroy(); }
});

for (const source of ['time | :', 'time && :', 'time || :']) test(`invalid timed pipeline is rejected: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try { assert.throws(() => new DurableExecution(source, { fs, commands: new CommandRegistry() }), /Expected timed command/); }
  finally { await fs.destroy(); }
});

test('timing formats consume the retained pattern-work budget', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'time :';
  let execution = new DurableExecution(source, { fs, commands, env: { TIMEFORMAT: 'x'.repeat(256) }, limits: { maxPatternSteps: 100 } });
  try {
    for (let steps = 0; steps < 50; steps++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxPatternSteps: 10000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-time-report') break;
    }
    await assert.rejects(execution.step(), /Pattern work limit exceeded/);
  } finally { await fs.destroy(); }
});
