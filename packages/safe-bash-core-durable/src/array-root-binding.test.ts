import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results for bindings through a self-referencing local array name.
const cases = [
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; export ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; declare -g ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"one\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; unset ref; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\")\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; export ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; declare -g ref=changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"one\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; unset ref; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([0]=\"zero\" )\n"
  },
  {
    "source": "unset PWD OLDPWD; a=(zero one); f() { local -n a=a OLDPWD=\"a[1]\"; cd /; }; f; record \"${a[1]-missing}\" \"${#a[@]}\"",
    "status": 0,
    "stdout": "<missing><2>\n"
  },
  {
    "source": "a=(zero one); b=(outer old); f() { local -n b=a ref=\"b[1]\"; ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"onemore\")\n"
  },
  {
    "source": "a=(zero one); b=(outer old); f() { local -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); b=(outer old); f() { local -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); b=(outer old); f() { local -n b=a ref=\"b[1]\"; export ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"onemore\")\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n b=a ref=\"b[1]\"; ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"onemore\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"changed\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n b=a ref=\"b[1]\"; export ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"onemore\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n b=a ref=\"b[1]\"; ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"5\")\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"0\")\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"0\")\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n b=a ref=\"b[1]\"; export ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"5\")\n"
  },
  {
    "source": "declare -au a=(zero one); f() { local -n b=a ref=\"b[1]\"; ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -au a=([0]=\"ZERO\" [1]=\"ONEMORE\")\n"
  },
  {
    "source": "declare -au a=(zero one); f() { local -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -au a=([0]=\"ZERO\" [1]=\"CHANGED\")\n"
  },
  {
    "source": "declare -au a=(zero one); f() { local -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -au a=([0]=\"ZERO\" [1]=\"CHANGED\")\n"
  },
  {
    "source": "declare -au a=(zero one); f() { local -n b=a ref=\"b[1]\"; export ref+=more; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -au a=([0]=\"ZERO\" [1]=\"ONEMORE\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"one3\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; export ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"zero\" [1]=\"one3\")\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"one3\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -A a=([0]=zero [1]=one); f() { local -n a=a ref=\"a[1]\"; export ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"one3\" [0]=\"zero\" )\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n a=a ref=\"a[1]\"; ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"8\")\n"
  },
  {
    "source": "declare -ai a=(4 5); f() { local -n a=a ref=\"a[1]\"; export ref+=3; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"4\" [1]=\"8\")\n"
  },
  {
    "source": "a=(zero one two); i=1; f() { local -n a=a ref=\"a[i++]\"; ref=changed; }; f; record \"$i\" \"${a[@]}\"",
    "status": 0,
    "stdout": "<2><zero><changed><two>\n"
  },
  {
    "source": "a=(zero one two); f() { local -n a=a ref='a[$(record 1)]'; ref=changed; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[-1]\"; ref=changed; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "declare -A a=([a]=first [b]=second); f() { local -n a=a ref='a[\"b\"]'; ref=changed; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -A a=([b]=\"changed\" [a]=\"first\" )\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; (ref=child); }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"zero\" [1]=\"one\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; ref=changed; declare -ga a=(new value); ref=last; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"new\" [1]=\"last\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; g() { ref=changed; }; g; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -a a=([0]=\"zero\" [1]=\"changed\")\n"
  },
  {
    "source": "a=(zero one); f() { local -n a=a ref=\"a[1]\"; g() { local a=(inner local); ref=changed; record \"${a[@]}\"; }; g; }; f; declare -p a",
    "status": 0,
    "stdout": "<inner><changed>\ndeclare -a a=([0]=\"zero\" [1]=\"one\")\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`array root binding: ${fixture.source}, restore=${restore}`, async () => {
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

for (const cancel of [false, true]) test(`selected outer array binding validates its owner and survives KILL=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=(zero one); i=1; f() { local -n a=a ref="a[i++]"; ref=changed; }; f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'a') { reached = true; break; }
    }
    assert.ok(reached);
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const owner = state.frames.findIndex((frame: { binding?: { local?: number } }) => frame.binding?.local !== undefined);
    assert.ok(owner >= 0);
    for (const local of [-1, owner, state.frames.length, 0.5]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].binding.local = local;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, cancel ? 137 : 0);
    const variables = JSON.parse(execution.snapshot()).variables;
    assert.deepEqual(variables.a.elements, [['0', 'zero'], ['1', cancel ? 'one' : 'changed']]);
    assert.equal(variables.i, cancel ? '1' : '2');
  } finally { await fs.destroy(); }
});
