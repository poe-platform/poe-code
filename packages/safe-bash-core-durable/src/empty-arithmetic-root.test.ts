import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; native Bash is not invoked by this suite.
const cases = [
  {
    "source": "declare -n b; declare -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b; declare -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -n b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b; declare -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -nr b; declare -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -r b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\nb: readonly variable\n"
  },
  {
    "source": "declare -nr b; declare -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -nr b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -nr b; declare -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -r b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\nb: readonly variable\n"
  },
  {
    "source": "declare -nr b; f(){ local -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -nr b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -nr b; f(){ local -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -nr b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -nr b; f(){ local -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -nr b\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -n b=missing; declare -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b=missing; declare -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"missing\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b=missing; declare -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b=missing; f(){ local -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"missing\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b=missing; f(){ local -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"missing\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b=missing; f(){ local -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"missing\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n c b=c; declare -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n c b=c; declare -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n c b=c; declare -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n c b=c; f(){ local -n ref='b[$(printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "declare -n c b=c; f(){ local -n ref='b[$(printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n c b=c; f(){ local -n ref='b[$(printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[\\$(printf -- 0)]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b\ndeclare -n ref=\"b[-1]\"\n",
    "stderr": "b[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b\ndeclare -n ref=\"b[-1]\"\n",
    "stderr": "b: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[-1]'; ((ref+=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b\ndeclare -n ref=\"b[-1]\"\n",
    "stderr": "b: bad array subscript\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b\ndeclare -n ref=\"b[@]\"\n",
    "stderr": "b[@]: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b\ndeclare -n ref=\"b[@]\"\n",
    "stderr": "b[@]: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[@]'; ((ref+=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b\ndeclare -n ref=\"b[@]\"\n",
    "stderr": "b[@]: bad array subscript\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b\ndeclare -n ref=\"b[i++]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b\ndeclare -n ref=\"b[i++]\"\n",
    "stderr": ""
  },
  {
    "source": "i=0; declare -n b; f(){ local -n ref='b[i++]'; ((ref+=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; :; }; f",
    "status": 0,
    "stdout": "status=0 i=2\ndeclare -n b\ndeclare -n ref=\"b[i++]\"\n",
    "stderr": "((: `': not a valid identifier\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`empty arithmetic root: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const cancel of [null, 'TERM', 'KILL'] as const) test(`empty root retains subscript effects and deferred diagnostics: ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'index', async execute(context) {
    effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 };
  } }]);
  const source = "declare -n b; f(){ local -n ref='b[$(index)]'; ((ref=7)); }; f";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'substitution-enter') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 0);
    const snapshot = execution.snapshot();
    assert.equal(JSON.parse(snapshot).frames.find((frame: { kind: string }) => frame.kind === 'arithmetic-reference').rejectedRoot, '');
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal(cancel, '0');
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, cancel === 'KILL' ? 137 : cancel === 'TERM' ? 143 : 0);
    assert.equal(effects, cancel ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), cancel ? '' : "((: `': not a valid identifier\n");
  } finally { await fs.destroy(); }
});
