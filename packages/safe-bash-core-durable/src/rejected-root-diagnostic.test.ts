import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; native Bash is not invoked by this suite.
const cases = [
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[-2]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[-2]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-2]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-2]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[*]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[*]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "b[*]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[*]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[*]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[1/0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\n1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "",
    "stderr": "warning: b: circular name reference\n1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[1/0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "read: `a[1]': not a valid identifier\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "((: `a[1]': not a valid identifier\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[i++]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; read ref <<< 7; printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "b[i++]: bad array subscript\n"
  },
  {
    "source": "i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; ((ref=7)); printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "b[i++]: bad array subscript\n"
  },
  {
    "source": "i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; read ref <<< 7; printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "warning: b: circular name reference\nb[i++]: bad array subscript\n"
  },
  {
    "source": "i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; ((ref=7)); printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "warning: b: circular name reference\nb[i++]: bad array subscript\n"
  },
  {
    "source": "set -u;i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; read ref <<< 7; printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "b[i++]: bad array subscript\n"
  },
  {
    "source": "set -u;i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; ((ref=7)); printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "b[i++]: bad array subscript\n"
  },
  {
    "source": "set -u;i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; read ref <<< 7; printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "warning: b: circular name reference\nb[i++]: bad array subscript\n"
  },
  {
    "source": "set -u;i=-1; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; ((ref=7)); printf \"i=%s\\n\" \"$i\"; }; f",
    "status": 0,
    "stdout": "i=0\n",
    "stderr": "warning: b: circular name reference\nb[i++]: bad array subscript\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`rejected root diagnostics: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
  } }]);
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

for (const signal of [null, 'KILL', 'TERM'] as const) test(`negative rejected root preserves its completed increment through ${signal}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `i=-1; a=(3 4); f(){ local -n b='a[1]' ref='b[i++]'; read ref <<< 7; }; f`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-arithmetic-error') { reached = true; break; }
    }
    assert.ok(reached);
    const snapshot = execution.snapshot();
    assert.equal(JSON.parse(snapshot).variables.i, '0');
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (signal) execution.deliverSignal(signal, '0');
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(JSON.parse(execution.snapshot()).variables.i, '0');
    assert.equal(execution.result.exitCode, signal === 'KILL' ? 137 : signal === 'TERM' ? 143 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), signal ? '' : 'b[i++]: bad array subscript\n');
  } finally { await fs.destroy(); }
});

