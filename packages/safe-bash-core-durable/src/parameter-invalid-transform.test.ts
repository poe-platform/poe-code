import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash results. Native diagnostic prefixes depend on the invocation.
const cases = [
  {"source": "printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "x: unbound variable\n", "status": 127},
  {"source": "printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "x: invalid indirect expansion\n", "status": 1},
  {"source": "set -u;printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "x: invalid indirect expansion\n", "status": 1},
  {"source": "x=; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "x=; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "x=; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": ": invalid variable name\n", "status": 1},
  {"source": "set -u;x=; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": ": invalid variable name\n", "status": 1},
  {"source": "x=abc; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=abc; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "x=abc; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=abc; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "x=abc; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;x=abc; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "!x: unbound variable\n", "status": 127},
  {"source": "declare -a x; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -a x; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "x: unbound variable\n", "status": 127},
  {"source": "declare -a x; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -a x; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "declare -a x; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -a x; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "!x: unbound variable\n", "status": 127},
  {"source": "x=(abc def); printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=(abc def); printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "x=(abc def); printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;x=(abc def); printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "x=(abc def); printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;x=(abc def); printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "!x: unbound variable\n", "status": 127},
  {"source": "declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "x: unbound variable\n", "status": 127},
  {"source": "declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -A x=([k]=abc); printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "!x: unbound variable\n", "status": 127},
  {"source": "declare -n x=y; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -n x=y; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "x: unbound variable\n", "status": 127},
  {"source": "declare -n x=y; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u;declare -n x=y; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "declare -n x=y; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "${!x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;declare -n x=y; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "${!x@Z}: bad substitution\n", "status": 127},
  {"source": "y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${x@Z}\"; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${x[@]@Z}\"; printf after", "stdout": "before", "stderr": "${x[@]@Z}: bad substitution\n", "status": 127},
  {"source": "y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "${!x@Z}: bad substitution\n", "status": 127},
  {"source": "set -u;y=abc; declare -n x=y; printf before; printf \"<%s>\" \"${!x@Z}\"; printf after", "stdout": "before", "stderr": "${!x@Z}: bad substitution\n", "status": 127},
  {"source": "printf before; printf \"<%s>\" \"${x@QQ}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@1}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@?}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@=}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@ }\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@é}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@Z$(printf effect >&2)}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "printf before; printf \"<%s>\" \"${x@Z${y:-x}}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@QQ}\"; printf after", "stdout": "before", "stderr": "${x@QQ}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@}\"; printf after", "stdout": "before", "stderr": "${x@}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@1}\"; printf after", "stdout": "before", "stderr": "${x@1}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@?}\"; printf after", "stdout": "before", "stderr": "${x@?}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@=}\"; printf after", "stdout": "before", "stderr": "${x@=}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@ }\"; printf after", "stdout": "before", "stderr": "${x@ }: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@é}\"; printf after", "stdout": "before", "stderr": "${x@é}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@Z$(printf effect 1>&2)}\"; printf after", "stdout": "before", "stderr": "${x@Z$(printf effect 1>&2)}: bad substitution\n", "status": 127},
  {"source": "x=value; printf before; printf \"<%s>\" \"${x@Z${y:-x}}\"; printf after", "stdout": "before", "stderr": "${x@Z${y:-x}}: bad substitution\n", "status": 127},
  {"source": "set --; printf before; printf \"<%s>\" \"${@@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -- a; printf before; printf \"<%s>\" \"${@@Z}\"; printf after", "stdout": "before", "stderr": "${@@Z}: bad substitution\n", "status": 127},
  {"source": "x=(a b); printf before; printf \"<%s>\" \"${x[3]@Z}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "x=(a b); i=0; printf before; printf \"<%s>\" \"${x[i++]@Z}\"; printf after", "stdout": "before", "stderr": "${x[i++]@Z}: bad substitution\n", "status": 127},
  {"source": "x=(a b); ref=\"x[i++]\"; i=0; trap 'printf \"i=%s\" \"$i\"' EXIT; printf before; printf \"<%s>\" \"${!ref@Z}\"; printf after", "stdout": "beforei=2", "stderr": "${!ref@Z}: bad substitution\n", "status": 127},
  {"source": "trap \"printf exit\" EXIT; x=a; printf before; printf \"%s\" \"${x@Z}\"; printf after", "stdout": "beforeexit", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "x=a; printf \"<%s>\" \"$(printf before; printf \"%s\" \"${x@Z}\"; printf after)\"; printf after", "stdout": "<before>after", "stderr": "${x@Z}: bad substitution\n", "status": 0},
  {"source": "f(){ printf before; printf \"%s\" \"${x@Z}\"; }; x=a; f; printf after", "stdout": "before", "stderr": "${x@Z}: bad substitution\n", "status": 127},
  {"source": "declare -a x; printf before; printf \"<%s>\" \"${!x@Q}\"; printf after", "stdout": "before<>after", "stderr": "", "status": 0},
  {"source": "set -u; declare -a x; printf before; printf \"<%s>\" \"${!x@Q}\"; printf after", "stdout": "before", "stderr": "!x: unbound variable\n", "status": 127},
  {"source": "set -u; declare -n x=y; printf before; printf \"<%s>\" \"${x@Q}\"; printf after", "stdout": "before", "stderr": "x: unbound variable\n", "status": 127},
  {"source": "printf before; printf \"<%s>\" \"${!pre_@:-x}\"; printf after", "stdout": "before", "stderr": "pre_: invalid indirect expansion\n", "status": 1},
  {"source": "pre_=x; x=abc; set -- x; printf before; printf \"<%s>\" \"${!pre_@:-x}\"; printf after", "stdout": "before", "stderr": "${!pre_@:-x}: bad substitution\n", "status": 127},
  {"source": "printf before; printf \"<%s>\" \"${!1@}\"; printf after", "stdout": "before", "stderr": "${!1@}: bad substitution\n", "status": 1},
  {"source": "pre_=x; x=abc; set -- x; printf before; printf \"<%s>\" \"${!1@}\"; printf after", "stdout": "before", "stderr": "${!1@}: bad substitution\n", "status": 1},
  {"source": "printf before; printf \"<%s>\" \"${!pre_@@}\"; printf after", "stdout": "before", "stderr": "pre_: invalid indirect expansion\n", "status": 1},
  {"source": "pre_=x; x=abc; set -- x; printf before; printf \"<%s>\" \"${!pre_@@}\"; printf after", "stdout": "before", "stderr": "${!pre_@@}: bad substitution\n", "status": 127},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`invalid transform ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

test('invalid transforms retain the selected binding across signals and reject forged phases', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `trap 'unset x' USR1; x=value; printf before; : "\${x@Z}"; printf after`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-parameter-transform') { /* Select the failing operand. */ }
    const saved = execution.snapshot();
    for (const change of [
      (frame: Record<string, unknown>) => { frame.phase = 'match'; },
      (frame: Record<string, unknown>) => { frame.operands = []; },
      (frame: Record<string, unknown>) => { frame.part = 1; },
    ]) {
      const state = JSON.parse(saved);
      change(state.frames.findLast((frame: Record<string, unknown>) => frame.kind === 'parameter'));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    execution.deliverSignal('USR1');
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      await execution.step();
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'before');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '${x@Z}: bad substitution\n');
  } finally { await fs.destroy(); }
});
