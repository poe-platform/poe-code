import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
// Recorded Bash results; invocation-dependent prefixes are omitted.
const cases = [
  {"source": "declare 'a[0]=one'; declare -p a", "stdout": "declare -a a=([0]=\"one\")\n", "stderr": "", "status": 0},
  {"source": "declare -a 'a[2]=two'; declare -p a", "stdout": "declare -a a=([2]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "declare -A 'a[key]=value'; declare -p a", "stdout": "declare -A a=([key]=\"value\" )\n", "stderr": "", "status": 0},
  {"source": "a=old; declare 'a[0]+=new'; declare -p a", "stdout": "declare -a a=([0]=\"oldnew\")\n", "stderr": "", "status": 0},
  {"source": "f(){ local 'a[1]=inner'; declare -p a; }; a=outer; f; printf '%s' \"$a\"", "stdout": "declare -a a=([1]=\"inner\")\nouter", "stderr": "", "status": 0},
  {"source": "i=0; declare 'a[i++]=value'; declare -p a; printf '%s' \"$i\"", "stdout": "declare -a a=([0]=\"value\")\n1", "stderr": "", "status": 0},
  {"source": "declare 'a[$(printf side >&2; printf 2)]=value'; declare -p a", "stdout": "declare -a a=([2]=\"value\")\n", "stderr": "side", "status": 0},
  {"source": "declare -A 'a[$(printf key)]=value'; declare -p a", "stdout": "declare -A a=([key]=\"value\" )\n", "stderr": "", "status": 0},
  {"source": "declare 'a[0]=(one two)'; declare -p a", "stdout": "declare -a a=([0]=\"(one two)\")\n", "stderr": "warning: a[0]=(one two): quoted compound array assignment deprecated\n", "status": 0},
  {"source": "readonly 'a[0]=value'; printf after", "stdout": "after", "stderr": "readonly: `a[0]': not a valid identifier\n", "status": 0},
  {"source": "export 'a[0]=value'; printf after", "stdout": "after", "stderr": "export: `a[0]': not a valid identifier\n", "status": 0},
  {"source": "declare 'a[0]'; declare -p a", "stdout": "declare -a a\n", "stderr": "", "status": 0},
  {"source": "x='a[2]=value'; declare \"$x\"; declare -p a", "stdout": "declare -a a=([2]=\"value\")\n", "stderr": "", "status": 0},
  {"source": "declare -A 'a[x=y]=value'; declare -p a", "stdout": "declare -A a=([x=y]=\"value\" )\n", "stderr": "", "status": 0},
  {"source": "i=0; declare 'a[i=2]=value'; declare -p a i", "stdout": "declare -a a=([2]=\"value\")\ndeclare -- i=\"2\"\n", "stderr": "", "status": 0},
  {"source": "a=(outer); f(){ local 'a[${#a[@]}]=inner'; declare -p a; }; f; declare -p a", "stdout": "declare -a a=([0]=\"inner\")\ndeclare -a a=([0]=\"outer\")\n", "stderr": "", "status": 0},
  {"source": "declare -n ref=a; declare 'ref[2]=value'; declare -p a ref", "stdout": "declare -a ref=([2]=\"value\")\n", "stderr": "warning: ref: removing nameref attribute\ndeclare: a: not found\n", "status": 1},
  {"source": "declare -A a=([key]=old); declare 'a[key]+=new'; declare -p a", "stdout": "declare -A a=([key]=\"oldnew\" )\n", "stderr": "", "status": 0},
  {"source": "declare 'a[0]=${notexpanded}'; declare -p a", "stdout": "declare -a a=([0]=\"\\${notexpanded}\")\n", "stderr": "", "status": 0},
  {"source": "declare -i 'a[0]=1+2'; declare -p a", "stdout": "declare -ai a=([0]=\"3\")\n", "stderr": "", "status": 0},
  {"source": "declare -r 'a[0]=value'; declare -p a; a[0]=next", "stdout": "declare -ar a=()\n", "stderr": "a: readonly variable\na: readonly variable\n", "status": 1},
  {"source": "declare 'a[-1]=x'; printf '<%s>' \"$?\"; declare -p a", "stdout": "<1>declare -a a=()\n", "stderr": "a[-1]: bad array subscript\n", "status": 0},
  {"source": "declare 'a[1/0]=x'; printf after", "stdout": "", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "declare 'a[0]=one' 'a[1]=two'; declare -p a", "stdout": "declare -a a=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
  {"source": "name='a[0]=(one two)'; declare \"$name\"; declare -p a", "stdout": "declare -a a=([0]=\"(one two)\")\n", "stderr": "warning: a[0]=(one two): quoted compound array assignment deprecated\n", "status": 0},
  {"source": "f(){ local -g 'a[2]=value'; }; f; declare -p a", "stdout": "declare -a a=([2]=\"value\")\n", "stderr": "", "status": 0},
  {"source": "a=outer; f(){ local 'a[$(printf side >&2; printf 2)]=value'; declare -p a; }; f; declare -p a", "stdout": "declare -a a=([2]=\"value\")\ndeclare -- a=\"outer\"\n", "stderr": "side", "status": 0},
  {"source": "declare 'a[$(printf key >&2; printf 1)]=${literal}'; declare -p a", "stdout": "declare -a a=([1]=\"\\${literal}\")\n", "stderr": "key", "status": 0},
  {"source": "a=(outer); f(){ local 'a[$a]=inner'; declare -p a; }; f; declare -p a", "stdout": "declare -a a=([0]=\"inner\")\ndeclare -a a=([0]=\"outer\")\n", "stderr": "", "status": 0},
  {"source": "a=outer; f(){ declare -g 'a[2]=inner'; }; f; declare -p a", "stdout": "declare -a a=([0]=\"outer\" [2]=\"inner\")\n", "stderr": "", "status": 0},
  {"source": "a=outer; f(){ local a=local; declare -g 'a[2]=global'; declare -p a; }; f; declare -p a", "stdout": "declare -a a=([0]=\"local\" [2]=\"global\")\ndeclare -a a=([0]=\"outer\")\n", "stderr": "", "status": 0},
  {"source": "a=outer; a=temp declare 'a[2]=new'; declare -p a", "stdout": "declare -a a=([0]=\"outer\" [2]=\"new\")\n", "stderr": "", "status": 0},
  {"source": "a=outer; a=temp declare -g 'a[2]=new'; declare -p a", "stdout": "declare -a a=([0]=\"outer\" [2]=\"new\")\n", "stderr": "", "status": 0},
  {"source": "declare -A a=([key]=old); a=temp declare 'a[key]=new'; declare -p a", "stdout": "declare -a a=([0]=\"new\")\n", "stderr": "", "status": 0},
  {"source": "declare -a a=(old); declare -A 'a[key]=new'; printf '<%s>' \"$?\"; declare -p a", "stdout": "<1>declare -a a=([0]=\"old\")\n", "stderr": "declare: a: cannot convert indexed to associative array\n", "status": 0},
  {"source": "a=(old); declare 'a[-2]=new'; printf '<%s>' \"$?\"; declare -p a", "stdout": "<1>declare -a a=([0]=\"old\")\n", "stderr": "a[-2]: bad array subscript\n", "status": 0},
  {"source": "declare -A 'a[\"\"]=new'; printf '<%s>' \"$?\"; declare -p a", "stdout": "<1>declare -A a=()\n", "stderr": "a[\"\"]: bad array subscript\n", "status": 0},
  {"source": "declare -n ref=a; declare 'ref[0]'; declare -p ref", "stdout": "declare -a ref\n", "stderr": "", "status": 0},
  {"source": "a=outer; f(){ local -I 'a[1]=inner'; declare -p a; }; f; declare -p a", "stdout": "declare -a a=([1]=\"inner\")\ndeclare -- a=\"outer\"\n", "stderr": "", "status": 0},
  {"source": "readonly a=old; declare 'a[0]=new'; printf after; declare -p a", "stdout": "afterdeclare -r a=\"old\"\n", "stderr": "declare: a: readonly variable\n", "status": 0},
  {"source": "declare -r 'a[2]=new' b=ok; printf after; declare -p a b", "stdout": "afterdeclare -ar a=()\ndeclare -r b=\"ok\"\n", "stderr": "a: readonly variable\n", "status": 0},
  {"source": "declare -i 'a[i++]=2+3' 'a[i++]+=4'; declare -p a i", "stdout": "declare -ai a=([0]=\"5\" [1]=\"4\")\ndeclare -- i=\"2\"\n", "stderr": "", "status": 0},
  {"source": "i=0; declare 'a[i++]=1' 'a[i++]=2'; declare -p a i", "stdout": "declare -a a=([0]=\"1\" [1]=\"2\")\ndeclare -- i=\"2\"\n", "stderr": "", "status": 0},
  {"source": "declare -n 'a[0]=x'; printf after; declare -p a", "stdout": "after", "stderr": "declare: a[0]: reference variable cannot be an array\ndeclare: a: not found\n", "status": 1},
  {"source": "declare +a 'a[0]=x'; printf after; declare -p a", "stdout": "afterdeclare -a a=()\n", "stderr": "declare: a: cannot destroy array variables in this way\n", "status": 0},
  {"source": "declare -A a; declare +A 'a[key]=x'; printf after; declare -p a", "stdout": "afterdeclare -A a\n", "stderr": "declare: a: cannot destroy array variables in this way\n", "status": 0},
  {"source": "declare 'a[$(printf side >&2)]=x'; printf after; declare -p a", "stdout": "afterdeclare -a a=([0]=\"x\")\n", "stderr": "side", "status": 0},
  {"source": "set -u; declare 'a[missing]=x'; printf after", "stdout": "", "stderr": "missing: unbound variable\n", "status": 127},
  {"source": "declare 'a[1/0]=x'; printf skipped\nprintf after", "stdout": "", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "trap 'printf exit' EXIT; declare 'a[1/0]=x'", "stdout": "exit", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "printf '[%s]' \"$(declare 'a[1/0]=x'; printf skipped)\"; printf after", "stdout": "[]after", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 0},
  {"source": "declare -A 'a[x=y]+=value'; declare -p a", "stdout": "declare -A a=([x=y]=\"value\" )\n", "stderr": "", "status": 0},
  {"source": "declare 'a[0]' 'a[1]'; declare -p a", "stdout": "declare -a a\n", "stderr": "", "status": 0},
  {"source": "declare 'a[$(printf skipped >&2)]'; declare -p a", "stdout": "declare -a a\n", "stderr": "", "status": 0},
  {"source": "f(){ local -g a=(one two); }; f; declare -p a", "stdout": "declare -a a=([0]=\"one\" [1]=\"two\")\n", "stderr": "", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`quoted declaration ${index}, restore=${restore}`, async () => {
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

test('quoted declarations retain a selected member and run subscript commands once', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 };
  } }, createPrintfCommand()]);
  const source = 'i=0; trap "i=9; printf signal" USR1; declare \'a[$(key)+i++]=value\'; declare -p a i';
  try {
    let execution = new DurableExecution(source, { fs, commands }), delivered = false;
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-array-assignment' && event.key === '2') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'signaldeclare -a a=([2]="value")\ndeclare -- i="9"\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('quoted declaration checkpoints bind the compiled reference and value to their operand', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "declare 'a[2]=value' 'b[3]=other'";
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'before-array-assignment') break;
    const snapshot = execution.snapshot(), original = JSON.parse(snapshot);
    assert.equal(original.frames.at(-1).kind, 'array-assignment');
    assert.equal(typeof original.frames.at(-1).reference, 'number');
    for (const mutation of ['parent-reference', 'child-reference', 'value', 'operand', 'word']) {
      const state = JSON.parse(snapshot), child = state.frames.at(-1), parent = state.frames.at(-2);
      if (mutation === 'parent-reference') delete parent.reference;
      if (mutation === 'child-reference') delete child.reference;
      if (mutation === 'value') child.values = [['injected']];
      if (mutation === 'operand') parent.index++;
      if (mutation === 'word') child.word++;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
