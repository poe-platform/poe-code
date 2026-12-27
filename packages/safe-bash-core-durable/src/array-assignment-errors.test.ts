import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash results. Native diagnostic prefixes depend on the invocation.
const cases = [
  {"source": "printf before; a[]=x; printf after", "stdout": "before", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "printf before; declare -a a; a[]=x; printf after", "stdout": "before", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "printf before; declare -A a; a[]=x; printf after", "stdout": "before", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "printf before; a=([ ]=x); printf after", "stdout": "beforeafter", "stderr": "", "status": 0},
  {"source": "printf before; a[0]=(value); printf after", "stdout": "before", "stderr": "a[0]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; a=([0]=); printf after", "stdout": "beforeafter", "stderr": "", "status": 0},
  {"source": "printf before; declare -A a; a[\"\"]=x; printf after", "stdout": "before", "stderr": "a[\"\"]: bad array subscript\n", "status": 1},
  {"source": "printf before; a[]=$(printf side 1>&2; printf value); printf after", "stdout": "before", "stderr": "sidea[]: bad array subscript\n", "status": 1},
  {"source": "printf before; a[$(printf side 1>&2)]=(value); printf after", "stdout": "before", "stderr": "a[$(printf side 1>&2)]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; a[0]=($(printf side 1>&2)); printf after", "stdout": "before", "stderr": "a[0]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; a[]=($(printf side 1>&2)); printf after", "stdout": "before", "stderr": "a[]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; declare -a 'a[]=x'; printf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "f(){ local 'a[]=x'; printf inner; }; printf before; f; printf after", "stdout": "beforeinnerafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf before\na[]=x\nprintf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf before; a=([ ]=x); declare -p a", "stdout": "beforedeclare -a a=([0]=\"x\")\n", "stderr": "", "status": 0},
  {"source": "printf before; a[0]=(a b); printf after", "stdout": "before", "stderr": "a[0]: cannot assign list to array member\n", "status": 1},
  {"source": "trap \"printf exit\" EXIT; printf before; a[]=x; printf after", "stdout": "beforeexit", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "a=(old); printf before; a[0]+=($(printf side 1>&2)); printf after", "stdout": "before", "stderr": "a[0]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; declare -a a[0]=(x); printf after", "stdout": "before", "stderr": "a[0]: cannot assign list to array member\n", "status": 1},
  {"source": "printf before; declare -a a[]=$(printf side >&2); printf after", "stdout": "beforeafter", "stderr": "sidea[]: bad array subscript\n", "status": 0},
  {"source": "printf before; a=([]=x); printf after", "stdout": "beforeafter", "stderr": "[]=x: bad array subscript\n", "status": 0},
  {"source": "printf before; a=([]=x [1]=y); declare -p a", "stdout": "beforedeclare -a a=([1]=\"y\")\n", "stderr": "[]=x: bad array subscript\n", "status": 0},
  {"source": "declare -A a; printf before; a=([]=x [ok]=y); declare -p a", "stdout": "beforedeclare -A a=([ok]=\"y\" )\n", "stderr": "[]=x: bad array subscript\n", "status": 0},
  {"source": "printf before; a=([]=$(printf side >&2; printf x)); declare -p a", "stdout": "beforedeclare -a a=()\n", "stderr": "side[]=x: bad array subscript\n", "status": 0},
  {"source": "set -e; eval 'a[]=x; printf inner' || printf recovered\nprintf next", "stdout": "recoverednext", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "eval 'printf before; a[]=x; printf inner'; printf outer\nprintf next", "stdout": "beforeouternext", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "set -e; f(){ printf before; a[]=x; printf inner; }; f || printf recovered\nprintf next", "stdout": "before", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "f(){ local x=inner; printf before; a[]=x; printf skipped; }; x=outer; f\nprintf '%s' \"$x\"", "stdout": "beforeouter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "(printf before; a[]=x; printf skipped); printf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf '[%s]' \"$(printf before; a[]=x; printf skipped)\"; printf after", "stdout": "[before]after", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf before; : | a[]=x; printf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf before; a[]=x | :; printf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "set -e -o pipefail; printf before; : | a[]=x; printf after", "stdout": "before", "stderr": "a[]: bad array subscript\n", "status": 1},
  {"source": "trap 'printf exit; a[]=x; printf skipped' EXIT; printf before; exit 7", "stdout": "beforeexit", "stderr": "a[]: bad array subscript\n", "status": 7},
  {"source": "trap 'printf signal; a[]=x; printf skipped' USR1; kill -USR1 $$; printf skipped\nprintf after", "stdout": "signalskippedafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "a=(old); printf before; a[-2]=x; printf skipped\nprintf after", "stdout": "beforeafter", "stderr": "a[-2]: bad array subscript\n", "status": 0},
  {"source": "declare -A a; printf before; a[\"\"]+=x\nprintf after", "stdout": "beforeafter", "stderr": "a[\"\"]: bad array subscript\n", "status": 0},
  {"source": "printf before; a[\"\"]=x; declare -p a", "stdout": "beforedeclare -a a=([0]=\"x\")\n", "stderr": "", "status": 0},
  {"source": "printf before; a[ ]=x; declare -p a", "stdout": "beforedeclare -a a=([0]=\"x\")\n", "stderr": "", "status": 0},
  {"source": "printf before; a[]+=x; printf skipped\nprintf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "printf before; declare -a 'a[]+=x'; printf after", "stdout": "beforeafter", "stderr": "a[]: bad array subscript\n", "status": 0},
  {"source": "f(){ local a[0]=($(printf side >&2)); printf skipped; }; printf before; f\nprintf after", "stdout": "beforeafter", "stderr": "sidea[0]: cannot assign list to array member\n", "status": 0},
  {"source": "printf before; a=([-1]=x); printf after; declare -p a", "stdout": "beforeafterdeclare -a a=()\n", "stderr": "[-1]=x: bad array subscript\n", "status": 0},
  {"source": "printf before; a=([-1]=x [2]=y); printf after; declare -p a", "stdout": "beforeafterdeclare -a a=([2]=\"y\")\n", "stderr": "[-1]=x: bad array subscript\n", "status": 0},
  {"source": "declare -a a=([-1]=x); printf after", "stdout": "after", "stderr": "[-1]=x: bad array subscript\n", "status": 0},
  {"source": "a=(old); a+=([-2]=x); printf after; declare -p a", "stdout": "afterdeclare -a a=([0]=\"old\")\n", "stderr": "[-2]=x: bad array subscript\n", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`invalid array assignment ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-error') assert.ok(fixture.stderr.includes(typeof event.message === 'string' ? event.message : new TextDecoder().decode(Uint8Array.from(event.message))));
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

test('array target errors keep their selected failure across signals and restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap "printf signal; declare -A a" USR1; a[]=x\nprintf after';
  try {
    let execution = new DurableExecution(source, { fs, commands }), delivered = false;
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-error' && !delivered) { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'signalafter');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'a[]: bad array subscript\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('array target errors reject forged preparation and unwind destinations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a[0]=(x)\n:';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'before-array-error') break;
    const snapshot = execution.snapshot();
    const state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-1).phase, 'target-error');
    for (const patch of [{ arrayKind: 'forged' }, { arrayKind: 'indexed' }, { values: [['already expanded']] }, { expression: 'side effect' }, { scope: 'global' }, { word: 1 }]) {
      const changed = JSON.parse(snapshot);
      Object.assign(changed.frames.at(-1), patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i, JSON.stringify(patch));
    }
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'before-unwind') break;
    const unwind = JSON.parse(execution.snapshot());
    assert.equal(unwind.frames.at(-1).interrupt, 'array');
    unwind.frames.at(-1).target = unwind.frames.length - 2;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(unwind), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
