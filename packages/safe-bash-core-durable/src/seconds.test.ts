import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded native results; the unit clock holds elapsed time at zero.
const cases = [
  {"source": "printf %s \"${SECONDS@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "7|i", "stderr": "", "status": 0},
  {"source": "unset SECONDS; SECONDS=abc; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "f() { local SECONDS=abc; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"; }; f", "stdout": "abc|", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare -i SECONDS; printf %s \"${SECONDS@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "set -a; SECONDS=7; printf %s \"${SECONDS@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=abc; set | while IFS= read -r line; do case $line in SECONDS=*) printf %s \"$line\";; esac; done", "stdout": "SECONDS=0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; printf \"%s|%s\" \"${SECONDS@a}\" \"$SECONDS\"", "stdout": "i|7", "stderr": "", "status": 0},
  {"source": "SECONDS=7; f() { local -I SECONDS=2; printf \"%s|\" \"$SECONDS\"; }; f; printf %s \"$SECONDS\"", "stdout": "2|2", "stderr": "", "status": 0},
  {"source": "SECONDS=7; f() { local SECONDS=2; printf \"%s|\" \"$SECONDS\"; }; f; printf %s \"$SECONDS\"", "stdout": "2|7", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=1+2; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "0|i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=abc; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "0|i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=0x10; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "0|i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; SECONDS+=2; printf %s \"$SECONDS\"", "stdout": "72", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS+=2; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "72|i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=-2; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "-2|i", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=9223372036854775808; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=4294967297; printf %s \"$SECONDS\"", "stdout": "4294967297", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=$'\\377'; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; f() { local -I SECONDS; unset SECONDS; printf \"%s|%s|\" \"${SECONDS-unset}\" \"${SECONDS@a}\"; }; f; printf %s \"$SECONDS\"", "stdout": "unset|i|7", "stderr": "", "status": 0},
  {"source": "SECONDS=7; SECONDS[1]=2; declare -p SECONDS", "stdout": "declare -ai SECONDS=([0]=\"7\" [1]=\"2\")\n", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; declare -a SECONDS=(abc 1+2); declare -p SECONDS", "stdout": "declare -ai SECONDS=([0]=\"0\" [1]=\"3\")\n", "stderr": "", "status": 0},
  {"source": "SECONDS=7; : \"$SECONDS\"; set | while IFS= read -r line; do case $line in SECONDS=*) printf %s \"$line\";; esac; done", "stdout": "SECONDS=7", "stderr": "", "status": 0},
  {"source": "SECONDS=1+2; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; ((SECONDS+=2)); printf %s \"$SECONDS\"", "stdout": "9", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare SECONDS+=2; printf %s \"$SECONDS\"", "stdout": "9", "stderr": "", "status": 0},
  {"source": "SECONDS=7; export SECONDS+=2; printf %s \"$SECONDS\"", "stdout": "72", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare -n r=SECONDS; r+=2; printf %s \"$SECONDS\"", "stdout": "9", "stderr": "", "status": 0},
  {"source": "SECONDS=7; readonly SECONDS=2; printf %s \"$SECONDS\"", "stdout": "2", "stderr": "", "status": 0},
  {"source": "SECONDS=7; f() { local -I SECONDS; declare +i SECONDS; SECONDS=bad; }; f; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; (SECONDS=2); printf %s \"$SECONDS\"", "stdout": "7", "stderr": "", "status": 0},
  {"source": "SECONDS=7; value=$(SECONDS=2; printf %s \"$SECONDS\"); printf \"%s|%s\" \"$value\" \"$SECONDS\"", "stdout": "2|7", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=123abc; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=$'  0003 \\n'; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=$'  0003 \\t'; printf %s \"$SECONDS\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS=18446744073709551615; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; SECONDS=-9223372036854775808; printf %s \"$SECONDS\"", "stdout": "-9223372036854775808", "stderr": "", "status": 0},
  {"source": "read SECONDS <<< 1+2; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "printf -v SECONDS 1+2; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "readonly SECONDS=1+2; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "export SECONDS=1+2; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "declare SECONDS=1+2; printf %s \"$SECONDS\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "for SECONDS in 1+2; do printf %s \"$SECONDS\"; done", "stdout": "3", "stderr": "", "status": 0},
  {"source": "SECONDS=7; set -a; declare SECONDS=2; printf \"%s|%s\" \"$SECONDS\" \"${SECONDS@a}\"", "stdout": "2|ix", "stderr": "", "status": 0},
  {"source": "SECONDS=7; shopt -s localvar_inherit; f() { local SECONDS=3; }; f; printf %s \"$SECONDS\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "printf -v \"SECONDS[1]\" 1+2; printf %s \"${SECONDS[1]}\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "read \"SECONDS[1]\" <<< 1+2; printf %s \"${SECONDS[1]}\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "declare -n r=SECONDS; read r <<< 1+2; printf %s \"$SECONDS\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "declare -n r=SECONDS; printf -v r 1+2; printf %s \"$SECONDS\"", "stdout": "3", "stderr": "", "status": 0},
  {"source": "a=9; getopts a SECONDS -a; printf %s \"$SECONDS\"", "stdout": "0", "stderr": "", "status": 0},
  {"source": "SECONDS=7; f() { local -I SECONDS; unset SECONDS; : \"${SECONDS:=1+2}\"; printf %s \"$SECONDS\"; }; f", "stdout": "", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; read -a SECONDS <<< \"1+2 3+4\"; declare -p SECONDS", "stdout": "declare -ai SECONDS=([0]=\"3\" [1]=\"7\")\n", "stderr": "", "status": 0},
  {"source": "SECONDS=7; declare +i SECONDS; SECONDS[1]=1+2; declare -p SECONDS", "stdout": "declare -ai SECONDS=([0]=\"7\" [1]=\"3\")\n", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`SECONDS ${index}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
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

for (const restore of [false, true]) test(`SECONDS includes elapsed wall time while paused, restore=${restore}`, async context => {
  let now = 1790000000123, paused = false;
  context.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'SECONDS=7; : marker; printf "%s" "$SECONDS"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event?.kind === 'before-command' && event.offset === source.indexOf(': marker')) {
        paused = true; now = 1790000002000;
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(paused);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '9');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`SECONDS keeps its sampled value across a signal assignment, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'SECONDS=2; trap "SECONDS=7" USR1; printf "%s|%s" "${SECONDS@Q}" "$SECONDS"';
  let interrupted = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event?.kind === 'before-parameter-transform' && !interrupted) { interrupted = true; execution.deliverSignal('USR1'); }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), "'2'|7");
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const [imported, expected] of [['12', '12'], ['1+2', '0'], ['bad', '0'], ['-7', '-7']] as const) for (const restore of [false, true]) test(`SECONDS initializes from imported ${imported}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'printf "%s|%s" "$SECONDS" "${SECONDS@a}"';
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { SECONDS: imported } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected + '|ix');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

test('SECONDS snapshots reject malformed timer and dynamic binding data', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'SECONDS=7; :';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    await execution.step(); const snapshot = execution.snapshot();
    for (const timer of [null, {}, { origin: 1.5, initial: '0' }, { origin: Number.MAX_SAFE_INTEGER + 1, initial: '0' }, { origin: 1, initial: '1+2' }, { origin: 1, initial: '9223372036854775808' }, { origin: 1, initial: '0', extra: true }]) {
      const saved = JSON.parse(snapshot); saved.seconds = timer;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
    for (const binding of [{ kind: 'seconds', value: 1 }, { kind: 'seconds', value: '', integer: true }, { kind: 'seconds', value: '0', origin: 1 }]) {
      const saved = JSON.parse(snapshot); saved.variables.SECONDS = binding;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const saved = JSON.parse(snapshot); saved.variables.other = saved.variables.SECONDS;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`SECONDS child timers remain independent as wall time advances, restore=${restore}`, async context => {
  let now = 1790000000123;
  context.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const fixtures = [
    ['SECONDS=7; (SECONDS=2; : tick; printf "%s|" "$SECONDS"); printf %s "$SECONDS"', '3|8'],
    ['SECONDS=7; value=$(SECONDS=2; : tick; printf "%s|" "$SECONDS"); printf "%s%s" "$value" "$SECONDS"', '3|8'],
    ['SECONDS=7; { SECONDS=2; : tick; printf "%s|" "$SECONDS"; } & wait; printf %s "$SECONDS"', '3|8'],
    ['SECONDS=7; { SECONDS=2; : tick; printf "%s\\n" "$SECONDS"; } | read -r value; printf %s "$SECONDS"', '8'],
    ['SECONDS=7; read -r value < <(SECONDS=2; : tick; printf "%s\\n" "$SECONDS"); printf "%s|%s" "$value" "$SECONDS"', '3|8'],
    ['SECONDS=7; f() { local SECONDS=3; (declare -g SECONDS=2; : tick); }; f; printf %s "$SECONDS"', '8'],
    ['SECONDS=7; f() { local SECONDS=3; value=$(declare -g SECONDS=2; : tick); }; f; printf %s "$SECONDS"', '8'],
  ] as const;
  try {
    for (const [source, expected] of fixtures) {
      now = 1790000000123; let ticked = false;
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); await new Promise(resolve => setImmediate(resolve));
        if (event?.kind === 'before-command' && event.offset === source.indexOf(': tick')) { ticked = true; now = 1790000001000; }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.ok(ticked, source);
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), expected, source);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '', source);
      const saved = JSON.parse(execution.snapshot());
      assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.deepEqual(saved.retainedEndpoints, []);
    }
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`SECONDS exports the cached value before a later elapsed-time read, restore=${restore}`, async context => {
  let now = 1790000000123;
  context.mock.method(Date, 'now', () => now);
  const fs = createMemoryFuseFileSystem(), observed: unknown[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'observe', execute: command => { observed.push(command.env.SECONDS); return { exitCode: 0 }; } }]);
  const source = 'SECONDS=7; export SECONDS; observe; printf %s "$SECONDS"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event?.kind === 'before-command' && event.offset === source.indexOf('observe')) now = 1790000002000;
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(observed, ['7']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '9');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
