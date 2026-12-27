import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash output; omit the native invocation-specific diagnostic prefix.
const cases = [
  {"source": "printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 99, 104, 97, 110, 103, 101, 100, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "unset BASH_ARGV0; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; BASH_ARGV0=changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 62, 60, 98, 97, 115, 104, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "f() { local BASH_ARGV0=inner; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 105, 110, 110, 101, 114, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "(BASH_ARGV0=child; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"); printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 99, 104, 105, 108, 100, 62, 60, 99, 104, 105, 108, 100, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "x=$(BASH_ARGV0=child; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"); printf \"%s<%s><%s>\" \"$x\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 99, 104, 105, 108, 100, 62, 60, 99, 104, 105, 108, 100, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "readonly BASH_ARGV0; BASH_ARGV0=changed; printf forbidden", "stdout": [], "stderr": "BASH_ARGV0: readonly variable\n", "status": 1},
  {"source": "declare -a BASH_ARGV0=(one two); printf \"<%s><%s>\" \"$0\" \"${BASH_ARGV0[*]}\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 111, 110, 101, 32, 116, 119, 111, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=temporary printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "printf -v BASH_ARGV0 new; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 110, 101, 119, 62, 60, 110, 101, 119, 62], "stderr": "", "status": 0},
  {"source": "for BASH_ARGV0 in first second; do printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; done", "stdout": [60, 102, 105, 114, 115, 116, 62, 60, 102, 105, 114, 115, 116, 62, 60, 115, 101, 99, 111, 110, 100, 62, 60, 115, 101, 99, 111, 110, 100, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=$'\\377x'; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 255, 120, 62, 60, 255, 120, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=changed; declare -p BASH_ARGV0; p='\\s'; printf \"<%s>\" \"${p@P}\"", "stdout": [100, 101, 99, 108, 97, 114, 101, 32, 45, 45, 32, 66, 65, 83, 72, 95, 65, 82, 71, 86, 48, 61, 34, 99, 104, 97, 110, 103, 101, 100, 34, 10, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=changed; getopts a opt -z; printf \"<%s>\" \"$opt\"", "stdout": [60, 63, 62], "stderr": "changed: illegal option -- z\n", "status": 0},
  {"source": "BASH_ARGV0=changed; getopts a: opt -a; printf \"<%s>\" \"$opt\"", "stdout": [60, 63, 62], "stderr": "changed: option requires an argument -- a\n", "status": 0},
  {"source": "BASH_ARGV0=temporary :; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "f() { printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; BASH_ARGV0=temporary f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 116, 101, 109, 112, 111, 114, 97, 114, 121, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=temporary eval 'printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"'; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 116, 101, 109, 112, 111, 114, 97, 114, 121, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=first; BASH_ARGV0+=second; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 115, 101, 99, 111, 110, 100, 62, 60, 115, 101, 99, 111, 110, 100, 62], "stderr": "", "status": 0},
  {"source": "declare -i BASH_ARGV0=3+4; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 51, 43, 52, 62, 60, 51, 43, 52, 62], "stderr": "", "status": 0},
  {"source": "let \"BASH_ARGV0=42\"; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 52, 50, 62, 60, 52, 50, 62], "stderr": "", "status": 0},
  {"source": "read BASH_ARGV0 <<< changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 99, 104, 97, 110, 103, 101, 100, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "read -a BASH_ARGV0 <<< \"one two\"; printf \"<%s><%s>\" \"$0\" \"${BASH_ARGV0[*]}\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 111, 110, 101, 32, 116, 119, 111, 62], "stderr": "", "status": 0},
  {"source": "unset \"BASH_ARGV0[0]\"; BASH_ARGV0=changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 115, 104, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "declare -n ref=BASH_ARGV0; ref=changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 99, 104, 97, 110, 103, 101, 100, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "declare -n BASH_ARGV0=target; target=changed; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 116, 97, 114, 103, 101, 116, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "f() { local BASH_ARGV0=local; declare -g BASH_ARGV0=global; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 103, 108, 111, 98, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 103, 108, 111, 98, 97, 108, 62, 60, 103, 108, 111, 98, 97, 108, 62], "stderr": "", "status": 0},
  {"source": "f() { local -I BASH_ARGV0; BASH_ARGV0=local; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62], "stderr": "", "status": 0},
  {"source": "shopt -s localvar_inherit; f() { local BASH_ARGV0; BASH_ARGV0=local; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62], "stderr": "", "status": 0},
  {"source": "set -a; BASH_ARGV0=changed; declare -p BASH_ARGV0", "stdout": [100, 101, 99, 108, 97, 114, 101, 32, 45, 45, 32, 66, 65, 83, 72, 95, 65, 82, 71, 86, 48, 61, 34, 99, 104, 97, 110, 103, 101, 100, 34, 10], "stderr": "", "status": 0},
  {"source": "set -a; readonly BASH_ARGV0; declare -p BASH_ARGV0", "stdout": [100, 101, 99, 108, 97, 114, 101, 32, 45, 114, 32, 66, 65, 83, 72, 95, 65, 82, 71, 86, 48, 61, 34, 98, 97, 115, 104, 34, 10], "stderr": "", "status": 0},
  {"source": "export BASH_ARGV0; BASH_ARGV0=changed; declare -p BASH_ARGV0", "stdout": [100, 101, 99, 108, 97, 114, 101, 32, 45, 120, 32, 66, 65, 83, 72, 95, 65, 82, 71, 86, 48, 61, 34, 99, 104, 97, 110, 103, 101, 100, 34, 10], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=changed; : | { BASH_ARGV0=stage; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 115, 116, 97, 103, 101, 62, 60, 115, 116, 97, 103, 101, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62, 60, 99, 104, 97, 110, 103, 101, 100, 62], "stderr": "", "status": 0},
  {"source": "shopt -s lastpipe; : | { BASH_ARGV0=stage; }; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 115, 116, 97, 103, 101, 62, 60, 115, 116, 97, 103, 101, 62], "stderr": "", "status": 0},
  {"source": "{ BASH_ARGV0=background; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; } & wait; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 98, 97, 99, 107, 103, 114, 111, 117, 110, 100, 62, 60, 98, 97, 99, 107, 103, 114, 111, 117, 110, 100, 62, 60, 98, 97, 115, 104, 62, 60, 98, 97, 115, 104, 62], "stderr": "", "status": 0},
  {"source": "getopts a BASH_ARGV0 -a; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 97, 62, 60, 97, 62], "stderr": "", "status": 0},
  {"source": "declare -n ref=BASH_ARGV0; getopts a ref -a; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 97, 62, 60, 97, 62], "stderr": "", "status": 0},
  {"source": "BASH_ARGV0=5; ((BASH_ARGV0+=2)); printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 55, 62, 60, 55, 62], "stderr": "", "status": 0},
  {"source": "f() { local -I BASH_ARGV0; unset BASH_ARGV0; BASH_ARGV0=local; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"; }; f; printf \"<%s><%s>\" \"$0\" \"$BASH_ARGV0\"", "stdout": [60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62, 60, 108, 111, 99, 97, 108, 62], "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`BASH_ARGV0 ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, argv0: 'bash' });
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('getopts retains its diagnostic name when a signal changes BASH_ARGV0 after scanning', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap "BASH_ARGV0=after" USR1; getopts a option -z; printf "<%s>" "$0"';
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'before' }), signalled = false;
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-getopts-assignment') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<after>');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'before: illegal option -- z\n');
  } finally { await fs.destroy(); }
});

test('shell-name snapshots reject malformed values and foreign dynamic bindings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'BASH_ARGV0=changed; ( : )';
  try {
    let execution = new DurableExecution(source, { fs, commands }), savedScope = false;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot();
      for (const mutation of ['missing-name', 'nonvalue-name', 'dynamic-name', 'dynamic-value', 'extra-field']) {
        const state = JSON.parse(snapshot);
        if (mutation === 'missing-name') delete state.argv0;
        if (mutation === 'nonvalue-name') state.argv0 = 17;
        if (mutation === 'dynamic-name') state.variables.foreign = state.variables.BASH_ARGV0;
        if (mutation === 'dynamic-value') state.variables.BASH_ARGV0.value = {};
        if (mutation === 'extra-field') state.variables.BASH_ARGV0.current = 'forged';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
      }
      const state = JSON.parse(snapshot), saved = state.frames.find((frame: { saved?: unknown }) => frame.saved)?.saved;
      if (saved) {
        saved.argv0 = null;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        savedScope = true;
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(savedScope, true); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
