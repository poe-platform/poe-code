import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash behavior observes attributes and shadowed values, not wall time.
const cases = [
  {"source": "printf %s \"${EPOCHSECONDS@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "EPOCHSECONDS=7; declare -p EPOCHSECONDS | while IFS= read -r line; do printf %s \"${line%%=*}\"; done", "stdout": "declare -- EPOCHSECONDS", "stderr": "", "status": 0},
  {"source": "set -a; EPOCHSECONDS=7; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "set -a; readonly EPOCHSECONDS=7; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "r", "stderr": "", "status": 0},
  {"source": "set -a; declare EPOCHSECONDS=7; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "x", "stderr": "", "status": 0},
  {"source": "declare -i EPOCHSECONDS; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "declare +i EPOCHSECONDS; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "unset EPOCHSECONDS; EPOCHSECONDS=abc; printf \"%s|%s\" \"$EPOCHSECONDS\" \"${EPOCHSECONDS@a}\"", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "f() { local EPOCHSECONDS=abc; printf \"%s|%s\" \"$EPOCHSECONDS\" \"${EPOCHSECONDS@a}\"; }; f", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "f() { local -I EPOCHSECONDS; printf %s \"${EPOCHSECONDS@a}\"; }; f", "stdout": "", "stderr": "", "status": 0},
  {"source": "declare -n ref=EPOCHSECONDS; printf %s \"${ref@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "readonly EPOCHSECONDS; printf %s \"${EPOCHSECONDS@a}\"", "stdout": "r", "stderr": "", "status": 0},
  {"source": "declare -a EPOCHSECONDS=(one two); declare -p EPOCHSECONDS", "stdout": "declare -a EPOCHSECONDS=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "f() { local -I EPOCHSECONDS; unset EPOCHSECONDS; : \"${EPOCHSECONDS:=abc}\"; printf %s \"${EPOCHSECONDS-unset}\"; }; f", "stdout": "unset", "stderr": "", "status": 0},
  {"source": "printf %s \"${EPOCHREALTIME@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "EPOCHREALTIME=7; declare -p EPOCHREALTIME | while IFS= read -r line; do printf %s \"${line%%=*}\"; done", "stdout": "declare -- EPOCHREALTIME", "stderr": "", "status": 0},
  {"source": "set -a; EPOCHREALTIME=7; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "set -a; readonly EPOCHREALTIME=7; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "r", "stderr": "", "status": 0},
  {"source": "set -a; declare EPOCHREALTIME=7; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "x", "stderr": "", "status": 0},
  {"source": "declare -i EPOCHREALTIME; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "declare +i EPOCHREALTIME; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "unset EPOCHREALTIME; EPOCHREALTIME=abc; printf \"%s|%s\" \"$EPOCHREALTIME\" \"${EPOCHREALTIME@a}\"", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "f() { local EPOCHREALTIME=abc; printf \"%s|%s\" \"$EPOCHREALTIME\" \"${EPOCHREALTIME@a}\"; }; f", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "f() { local -I EPOCHREALTIME; printf %s \"${EPOCHREALTIME@a}\"; }; f", "stdout": "", "stderr": "", "status": 0},
  {"source": "declare -n ref=EPOCHREALTIME; printf %s \"${ref@a}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "readonly EPOCHREALTIME; printf %s \"${EPOCHREALTIME@a}\"", "stdout": "r", "stderr": "", "status": 0},
  {"source": "declare -a EPOCHREALTIME=(one two); declare -p EPOCHREALTIME", "stdout": "declare -a EPOCHREALTIME=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "f() { local -I EPOCHREALTIME; unset EPOCHREALTIME; : \"${EPOCHREALTIME:=abc}\"; printf %s \"${EPOCHREALTIME-unset}\"; }; f", "stdout": "unset", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`epoch variable ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, argv0: 'bash' });
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`epoch variables read the host clock and ignore assignments, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => 123.456);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'EPOCHSECONDS=7; EPOCHREALTIME=7; printf "%s|%s" "$EPOCHSECONDS" "$EPOCHREALTIME"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '1790000000|1790000000.123456');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const [elapsed, expected] of [[0.000999, '1790000000.000000'], [0.001, '1790000000.000001'], [123.000999, '1790000000.123000'], [123.999999, '1790000000.123999'], [999.999999, '1790000000.999999'], [1000, '1790000001.000000']] as const) for (const restore of [false, true]) test(`EPOCHREALTIME preserves fractional microseconds until formatting: ${elapsed}, restore=${restore}`, async context => {
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => elapsed);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'printf %s "$EPOCHREALTIME"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const expression of ['${EPOCHSECONDS@Q}', '${EPOCHREALTIME@Q}', '${EPOCHSECONDS[0]@Q}', '${EPOCHREALTIME[@]@Q}', '${EPOCHSECONDS:0:10}']) for (const restore of [false, true]) test(`epoch expansion ${expression} keeps its sampled value across a signal, restore=${restore}`, async context => {
  let elapsed = 123.456, interrupted = false;
  context.mock.method(Date, 'now', () => 1790000000000 + Math.floor(elapsed));
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => elapsed);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap \': "$EPOCHSECONDS" "$EPOCHREALTIME"\' USR1; printf "%s|%s" "' + expression + '" "$EPOCHSECONDS"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if ((event?.kind === 'before-parameter-transform' || event?.kind === 'before-parameter-slice') && !interrupted) {
        interrupted = true; elapsed = 2123.456; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(execution.executionState, 'finished');
    const sampled = expression.includes('EPOCHREALTIME') ? '1790000000.123456' : '1790000000';
    assert.equal(new TextDecoder().decode(execution.result.stdout), (expression.includes('@Q') ? "'" + sampled + "'" : sampled) + '|1790000002');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`epoch reads in child shells leave cached parent exports intact, restore=${restore}`, async context => {
  let elapsed = 123.456;
  context.mock.method(Date, 'now', () => 1790000000000 + Math.floor(elapsed));
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => elapsed);
  const fs = createMemoryFuseFileSystem(), observed: unknown[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'observe', execute: command => { observed.push([command.env.EPOCHSECONDS, command.env.EPOCHREALTIME]); return { exitCode: 0 }; } }]);
  const sources = [
    'export EPOCHSECONDS EPOCHREALTIME; (: tick; : "$EPOCHSECONDS" "$EPOCHREALTIME"); observe',
    'export EPOCHSECONDS EPOCHREALTIME; value=$(: tick; : "$EPOCHSECONDS" "$EPOCHREALTIME"); observe',
    'export EPOCHSECONDS EPOCHREALTIME; { : tick; : "$EPOCHSECONDS" "$EPOCHREALTIME"; } & wait; observe',
    'export EPOCHSECONDS EPOCHREALTIME; f() { local EPOCHSECONDS=shadow EPOCHREALTIME=shadow; value=$(: tick; declare -gp EPOCHSECONDS EPOCHREALTIME); }; f; observe',
  ];
  try {
    for (const source of sources) {
      elapsed = 123.456; observed.length = 0; let ticked = false;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); await new Promise(resolve => setImmediate(resolve));
        if (event?.kind === 'before-command' && event.offset === source.indexOf(': tick')) { elapsed = 2123.456; ticked = true; }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.ok(ticked, source);
      assert.equal(execution.executionState, 'finished', source);
      assert.deepEqual(observed, [['1790000000', '1790000000.123456']], source);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '', source);
    }
  } finally { await fs.destroy(); }
});

test('epoch snapshots reject malformed bindings and wrong dynamic variable names', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = ':';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    await execution.step(); const snapshot = execution.snapshot();
    for (const [name, kind] of [['EPOCHSECONDS', 'epoch-seconds'], ['EPOCHREALTIME', 'epoch-realtime']]) {
      for (const entry of [{ value: 1 }, { value: [255] }, { unassigned: false }, { integer: true }, { extra: true }]) {
        const saved = JSON.parse(snapshot); saved.variables[name!] = { kind, ...entry };
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
      }
      const saved = JSON.parse(snapshot); saved.variables.other = saved.variables[name!];
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});
