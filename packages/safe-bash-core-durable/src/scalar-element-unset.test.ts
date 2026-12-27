import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results for attributes after removing a scalar through an element reference.
const cases = [
  {
    "source": "declare -u a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\n"
  },
  {
    "source": "a=outer; f(){ declare -u a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\ndeclare -- a=\"outer\"\n"
  },
  {
    "source": "declare -l a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\n"
  },
  {
    "source": "a=outer; f(){ declare -l a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\ndeclare -- a=\"outer\"\n"
  },
  {
    "source": "declare -t a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\n"
  },
  {
    "source": "a=outer; f(){ declare -t a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\ndeclare -- a=\"outer\"\n"
  },
  {
    "source": "declare -x a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\n"
  },
  {
    "source": "a=outer; f(){ declare -x a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\ndeclare -- a=\"outer\"\n"
  },
  {
    "source": "declare -i a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\n"
  },
  {
    "source": "a=outer; f(){ declare -i a=5; declare -n ref='a[0]'; unset ref; a=new; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -n ref=\"a[0]\"\ndeclare -- a=\"outer\"\n"
  },
  {
    "source": "declare -u a=old; unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\n"
  },
  {
    "source": "declare -u a=old; f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -u a=\"NEW\"\n"
  },
  {
    "source": "declare -u a=(old); unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -au a=([0]=\"NEW\")\n"
  },
  {
    "source": "declare -u a=(old); f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -au a=([0]=\"NEW\")\n"
  },
  {
    "source": "declare -l a=old; unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\n"
  },
  {
    "source": "declare -l a=old; f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -l a=\"new\"\n"
  },
  {
    "source": "declare -l a=(old); unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -al a=([0]=\"new\")\n"
  },
  {
    "source": "declare -l a=(old); f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -al a=([0]=\"new\")\n"
  },
  {
    "source": "declare -t a=old; unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\n"
  },
  {
    "source": "declare -t a=old; f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -t a=\"new\"\n"
  },
  {
    "source": "declare -t a=(old); unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -at a=([0]=\"new\")\n"
  },
  {
    "source": "declare -t a=(old); f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -at a=([0]=\"new\")\n"
  },
  {
    "source": "declare -ut a=old; unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -tu a=\"NEW\"\n"
  },
  {
    "source": "declare -ut a=(old); unset \"a[0]\"; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -atu a=([0]=\"NEW\")\n"
  },
  {
    "source": "declare -ut a=(old); f(){ local -n a=a ref=\"a[0]\"; unset ref; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -atu a=([0]=\"NEW\")\n"
  },
  {
    "source": "declare -u a=old; declare -n ref=\"a[0]\"; (unset ref; a=new; declare -p a); declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -u a=\"OLD\"\n"
  },
  {
    "source": "declare -u a=old; f(){ local a=inside; declare -n ref=\"a[0]\"; unset ref; a=new; declare -p a; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"new\"\ndeclare -u a=\"OLD\"\n"
  },
  {
    "source": "declare -u a=old; f(){ local -n a=a ref=\"a[0]\"; g(){ unset ref; }; g; }; f; a=new; declare -p a",
    "status": 0,
    "stdout": "declare -u a=\"NEW\"\n"
  },
  {
    "source": "declare -u a=OLD; a=first declare -lx a; declare -n ref=\"a[0]\"; unset ref; a=Second; declare -p a",
    "status": 0,
    "stdout": "declare -- a=\"Second\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n a=a ref=\"a[0]\"; unset ref; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -- a\ndeclare -n ref=\"a[0]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n b=a ref=\"b[0]\"; unset ref; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "declare -n b=\"a\"\ndeclare -n ref=\"b[0]\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n a=a ref=\"a[1]\"; unset ref; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n a=\"a\"\ndeclare -n ref=\"a[1]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n b=a ref=\"b[1]\"; unset ref; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n a=a ref=\"a[-1]\"; unset ref; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n a=\"a\"\ndeclare -n ref=\"a[-1]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n b=a ref=\"b[-1]\"; unset ref; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n b=\"a\"\ndeclare -n ref=\"b[-1]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n a=a ref=\"a[@]\"; unset ref; declare -p a ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n a=\"a\"\ndeclare -n ref=\"a[@]\"\ndeclare -tu a=\"OLD\"\n"
  },
  {
    "source": "declare -ut a=old; f(){ local -n b=a ref=\"b[@]\"; unset ref; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "declare -n b=\"a\"\ndeclare -n ref=\"b[@]\"\ndeclare -tu a=\"OLD\"\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`scalar element attribute cleanup: ${fixture.source}, restore=${restore}`, async () => {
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

for (const cancel of [false, true]) test(`scalar attributes survive a pause before removal, KILL=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -ut a=old; declare -n ref="a[0]"; unset ref; a=new';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unset-element') { reached = true; break; }
    }
    assert.ok(reached);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.equal(saved.caseAttributes.a, 'u'); assert.ok(saved.tracedVariables.includes('a')); assert.equal(saved.variables.a, 'OLD');
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, cancel ? 137 : 0);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.a, cancel ? 'OLD' : 'new'); assert.equal(state.tracedVariables.includes('a'), cancel);
    assert.equal(state.caseAttributes.a, cancel ? 'u' : undefined);
  } finally { await fs.destroy(); }
});
