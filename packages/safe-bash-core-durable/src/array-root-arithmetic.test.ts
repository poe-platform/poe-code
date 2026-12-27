import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results for arithmetic reads and writes through local array name references.
const cases = [
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; ((ref=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; ((ref+=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"11\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref++))\" \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4><5>\ndeclare -a a=([0]=\"3\" [1]=\"5\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; let ref=7; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref*=2))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<8>\ndeclare -a a=([0]=\"3\" [1]=\"8\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; record \"$((0 && ref++))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; ((ref=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; ((ref+=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"11\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref++))\" \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4><5>\ndeclare -a a=([0]=\"3\" [1]=\"5\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; let ref=7; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref*=2))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<8>\ndeclare -a a=([0]=\"3\" [1]=\"8\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n b=a ref=\"b[1]\"; record \"$((0 && ref++))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; ((ref=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"7\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; ((ref+=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"11\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref++))\" \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4><5>\ndeclare -A a=([1]=\"5\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; let ref=7; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"7\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; record \"$((ref*=2))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<8>\ndeclare -A a=([1]=\"8\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n a=a ref=\"a[1]\"; record \"$((0 && ref++))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; ((ref=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"7\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; ((ref+=7)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"11\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref++))\" \"$((ref))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<4><5>\ndeclare -A a=([1]=\"5\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; let ref=7; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([1]=\"7\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; record \"$((ref*=2))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<8>\ndeclare -A a=([1]=\"8\" [0]=\"3\" )\n"
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); f() { local -n b=a ref=\"b[1]\"; record \"$((0 && ref++))\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; ((ref+=7)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><10><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; record \"$((ref++))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<3>\n<2><3><4><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; record \"$((ref+ref))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<7>\n<2><3><4><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; ((ref=ref+1)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><4><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; ((ref+=7)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><10><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; record \"$((ref++))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<3>\n<2><3><4><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; record \"$((ref+ref))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<7>\n<2><3><4><5><6>\n"
  },
  {
    "source": "a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; ((ref=ref+1)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; ((ref+=7)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><10><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; record \"$((ref++))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<3>\n<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; record \"$((ref+ref))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<7>\n<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n a=a ref='a[i++]'; ((ref=ref+1)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; ((ref+=7)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><10><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; record \"$((ref++))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<3>\n<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; record \"$((ref+ref))\"; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<7>\n<2><3><4><5><6>\n"
  },
  {
    "source": "shopt -s assoc_expand_once; a=(3 4 5 6); i=0; f() { local -n b=a ref='b[i++]'; ((ref=ref+1)); }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><3><4><5><6>\n"
  },
  {
    "source": "declare -A a=([key]=4); f() { local -n a=a ref='a[\"key\"]'; ((ref+=3)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([key]=\"7\" )\n"
  },
  {
    "source": "shopt -s assoc_expand_once; declare -A a=([key]=4); f() { local -n a=a ref='a[\"key\"]'; ((ref+=3)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([key]=\"7\" )\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; ( ((ref=7)) ); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; g() { ((ref=7)); }; g; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; g() { local a=(5 6); ((ref=7)); record \"${a[@]}\"; }; g; }; f; declare -p a",
    "status": 0,
    "stdout": "<5><7>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; declare -ga a=(8 9); ((ref+=3)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"8\" [1]=\"12\")\n"
  },
  {
    "source": "a=(3 4); f() { local -n a=a ref=\"a[1]\"; declare -gi result=ref+3; }; f; record \"$result\"; declare -p a",
    "status": 0,
    "stdout": "<7>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "set -u; a=(3 4); f() { local -n a=a ref=\"a[1]\"; ((ref+=3)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"7\")\n"
  },
  {
    "source": "set -u; a=(3 4); f() { local -n a=a ref=\"a[8]\"; ((ref+=3)); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\" [8]=\"3\")\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`arithmetic array root: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
  } finally { await fs.destroy(); }
});

for (const cancel of [false, true]) test(`outer arithmetic assignment retains prior index effects across KILL=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=(3 4); i=0; f() { local -n a=a ref="a[i++]"; ((ref+=7)); }; f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'a') { reached = true; break; }
    }
    assert.ok(reached);
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const owner = state.frames.findIndex((frame: { evaluation?: { frames: { selected?: { local?: number } }[] } }) => frame.evaluation?.frames.some(entry => entry.selected?.local !== undefined));
    assert.ok(owner >= 0);
    const selected = state.frames[owner].evaluation.frames.findIndex((entry: { selected?: { local?: number } }) => entry.selected?.local !== undefined);
    for (const local of [-1, owner, state.frames.length, 0.5]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].evaluation.frames[selected].selected.local = local;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, cancel ? 137 : 0);
    const variables = JSON.parse(execution.snapshot()).variables;
    assert.deepEqual(variables.a.elements, [['0', '3'], ['1', cancel ? '4' : '10']]);
    assert.equal(variables.i, '2');
  } finally { await fs.destroy(); }
});
