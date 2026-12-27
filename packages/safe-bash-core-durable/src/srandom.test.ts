import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { getEnvironmentValue, shellValueBytes } from 'safe-bash-contracts';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results observe attributes and shadowed values, avoiding random output.
// Builtin diagnostics use the package contract without Bash's process/line prefix.
const cases = [
  {"source": "printf '%s' \"${SRANDOM@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare -p SRANDOM | while IFS= read -r line; do printf '%s' \"${line%%=*}\"; done", "stdout": "declare -i SRANDOM", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { local SRANDOM=2; printf '%s|%s|%s' \"$SRANDOM\" \"$SRANDOM\" \"${SRANDOM@a}\"; }; f", "stdout": "2|2|", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { local -I SRANDOM; printf '%s' \"${SRANDOM@a}\"; }; f", "stdout": "i", "stderr": "", "status": 0},
  {"source": "unset SRANDOM; SRANDOM=two; printf '%s|%s|%s' \"$SRANDOM\" \"$SRANDOM\" \"${SRANDOM@a}\"", "stdout": "two|two|", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; SRANDOM=abc; set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "SRANDOM=abc", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare -a SRANDOM=(one two); declare -p SRANDOM", "stdout": "declare -ai SRANDOM=([0]=\"0\" [1]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; readonly SRANDOM; printf '%s' \"${SRANDOM@a}\"", "stdout": "ir", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; printf '%s' \"${SRANDOM@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare -n ref=SRANDOM; printf '%s' \"${ref@a}\"", "stdout": "i", "stderr": "", "status": 0},
  {"source": "set -a; SRANDOM=7; printf %s \"${SRANDOM@a}\"", "stdout": "ix", "stderr": "", "status": 0},
  {"source": "set -a; readonly SRANDOM=7; printf %s \"${SRANDOM@a}\"", "stdout": "irx", "stderr": "", "status": 0},
  {"source": "set -a; declare SRANDOM=7; printf %s \"${SRANDOM@a}\"", "stdout": "ix", "stderr": "", "status": 0},
  {"source": "set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "", "stderr": "", "status": 0},
  {"source": "SRANDOM=7; set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "SRANDOM=7", "stderr": "", "status": 0},
  {"source": "declare +i SRANDOM; SRANDOM=; set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "SRANDOM=", "stderr": "", "status": 0},
  {"source": "declare +i SRANDOM; SRANDOM=abc; SRANDOM+=def; set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "SRANDOM=abcdef", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; SRANDOM[1]=abc; printf %s \"${SRANDOM[1]}|${SRANDOM@a}\"", "stdout": "0|ai", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; read -a SRANDOM <<< \"abc 2\"; declare -p SRANDOM", "stdout": "declare -ai SRANDOM=([0]=\"0\" [1]=\"2\")\n", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; f() { local -I SRANDOM; printf %s \"${SRANDOM@a}\"; }; f", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; readonly SRANDOM; unset SRANDOM; printf %s end", "stdout": "end", "stderr": "unset: SRANDOM: cannot unset: readonly variable\n", "status": 0},
  {"source": "declare +i SRANDOM; SRANDOM=$'\\377'; set | while IFS= read -r line; do case $line in SRANDOM=*) printf '%s' \"$line\";; esac; done", "stdout": "SRANDOM=$'\\377'", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { local -I SRANDOM; unset SRANDOM; printf \"%s|%s\" \"${SRANDOM-unset}\" \"${SRANDOM@a}\"; }; f", "stdout": "unset|i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { local -I SRANDOM; unset SRANDOM; SRANDOM=2; printf %s \"${SRANDOM@a}\"; }; f", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; f() { local SRANDOM=1; declare -g SRANDOM=abc; }; f; set | while IFS= read -r line; do case $line in SRANDOM=*) printf %s \"$line\";; esac; done", "stdout": "SRANDOM=0", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; printf -v \"SRANDOM[1]\" abc; printf \"%s|%s\" \"${SRANDOM[1]}\" \"${SRANDOM@a}\"", "stdout": "0|ai", "stderr": "", "status": 0},
  {"source": "printf \"%s|\" \"${SRANDOM@a}\"; unset SRANDOM; declare -p SRANDOM", "stdout": "i|", "stderr": "declare: SRANDOM: not found\n", "status": 1},
  {"source": "SRANDOM=1; declare +i SRANDOM; SRANDOM=(abc 1+2); declare -p SRANDOM", "stdout": "declare -ai SRANDOM=([0]=\"0\" [1]=\"3\")\n", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare +i SRANDOM; declare -A SRANDOM=([key]=1+2); declare -p SRANDOM", "stdout": "declare -Ai SRANDOM=([key]=\"3\" )\n", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; shopt -s localvar_inherit; f() { local SRANDOM; printf %s \"${SRANDOM@a}\"; }; f", "stdout": "i", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { local SRANDOM=abc; printf %s \"${SRANDOM@a}|$SRANDOM\"; }; f", "stdout": "|abc", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; declare -n ref=SRANDOM; unset ref; SRANDOM=abc; printf %s \"${SRANDOM@a}|$SRANDOM\"", "stdout": "|abc", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; unset \"SRANDOM[0]\"; SRANDOM=abc; printf %s \"${SRANDOM@a}|$SRANDOM\"", "stdout": "|abc", "stderr": "", "status": 0},
  {"source": "SRANDOM=1; f() { printf %s \"$SRANDOM|${SRANDOM@a}\"; }; SRANDOM=2 f", "stdout": "2|x", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`SRANDOM ${index}, restore=${restore}`, async () => {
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

for (const entropy of [0, 4294967295]) for (const restore of [false, true]) test(`SRANDOM returns unsigned entropy and ignores seed assignments: ${entropy}, restore=${restore}`, async context => {
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(entropy); return bytes; });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'SRANDOM=12; printf "%s|%s|%s|%s|" "$SRANDOM" "$SRANDOM" "${SRANDOM[0]}" "${SRANDOM[@]}"; ((SRANDOM=7)); printf "%s|%s|%s" "$((SRANDOM))" "${#SRANDOM}" "${SRANDOM@Q}"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), Array(5).fill(String(entropy)).join('|') + `|${String(entropy).length}|'${entropy}'`);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const expression of ['${SRANDOM@Q}', '${SRANDOM[0]@Q}', '${SRANDOM[@]@Q}', '${SRANDOM:0:1}']) for (const restore of [false, true]) test(`SRANDOM keeps ${expression} across a signal and restore=${restore}`, async context => {
  let entropy = 7, interrupted = false;
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(entropy); return bytes; });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "trap ': \"$SRANDOM\"' USR1; printf \"%s|%s\" \"" + expression + "\" \"$SRANDOM\"";
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if ((event?.kind === 'before-parameter-transform' || event?.kind === 'before-parameter-slice') && !interrupted) {
        interrupted = true; entropy = 9; execution.deliverSignal('USR1');
      }
      if (event?.kind === 'trap-leave') assert.equal(JSON.parse(execution.snapshot()).variables.SRANDOM.value, '9');
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), expression.includes('@Q') ? "'7'|9" : '7|9');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const [source, expected] of [
  ['observe', undefined],
  ['set -a; SRANDOM=12; observe', '12'],
  ['export SRANDOM; SRANDOM=12; observe', '12'],
  ['export SRANDOM; : "$SRANDOM"; observe', '4294967295'],
  ['export SRANDOM; declare +i SRANDOM; SRANDOM=; observe', ''],
  ['export SRANDOM; declare +i SRANDOM; SRANDOM=abc; SRANDOM+=def; observe', 'abcdef'],
  ['SRANDOM=12 observe', '12'],
  ["export SRANDOM; declare +i SRANDOM; SRANDOM=$'\\377'; observe", [255]],
] as const) for (const restore of [false, true]) test(`SRANDOM export uses its cached value, restore=${restore}: ${source}`, async context => {
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(4294967295); return bytes; });
  const fs = createMemoryFuseFileSystem(), observed: unknown[] = [];
  const commands = new CommandRegistry([{ name: 'observe', execute: command => { const value = getEnvironmentValue(command.env, 'SRANDOM'); observed.push(value === undefined || typeof value === 'string' ? value : Array.from(shellValueBytes(value))); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { SRANDOM: '12' } });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(observed, [expected]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`SRANDOM cached binding belongs to its child shell, restore=${restore}`, async context => {
  context.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint32Array) => { bytes.fill(7); return bytes; });
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const sources = [
    'SRANDOM=1; (: "$SRANDOM"); SRANDOM+=2',
    'SRANDOM=1; value=$(: "$SRANDOM"); SRANDOM+=2',
    'SRANDOM=1; : "$SRANDOM" & wait; SRANDOM+=2',
    'SRANDOM=1; printf "%s\\n" "$SRANDOM" | read -r value; SRANDOM+=2',
    'SRANDOM=1; read -r value < <(printf "%s\\n" "$SRANDOM"); SRANDOM+=2',
    'SRANDOM=1; f() { local SRANDOM=3; (declare -g SRANDOM=2); }; f; SRANDOM+=2',
    'SRANDOM=1; f() { local SRANDOM=3; value=$(declare -g SRANDOM=2); }; f; SRANDOM+=2',
  ];
  try {
    for (const source of sources) {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
      for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
        await execution.step(); await new Promise(resolve => setImmediate(resolve));
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', source);
      const saved = JSON.parse(execution.snapshot());
      assert.equal(saved.variables.SRANDOM.value, source.includes('local SRANDOM') ? '9' : '3', source);
      assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.deepEqual(saved.retainedEndpoints, []);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '', source);
    }
  } finally { await fs.destroy(); }
});

test('SRANDOM rejects malformed snapshot bindings before execution', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = ':';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    await execution.step();
    const snapshot = execution.snapshot();
    for (const binding of [
      { kind: 'srandom', value: 1 }, { kind: 'srandom', value: null },
      { kind: 'srandom', value: [256] }, { kind: 'srandom', value: [] },
      { kind: 'srandom', integer: true }, { kind: 'srandom', unassigned: false },
      { kind: 'srandom', seed: 1 }, { kind: 'srandom', value: '1', extra: true },
    ]) {
      const saved = JSON.parse(snapshot); saved.variables.SRANDOM = binding;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const saved = JSON.parse(snapshot); saved.variables.other = saved.variables.SRANDOM;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});
