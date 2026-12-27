import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results with USR1 delivered before substitution completes.
// Native Bash is not invoked by this suite.
const cases = [
  {
    "source": "a=(3 4); declare -n c=b; trap 'unset -n b; b=(9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); declare -n c=b; trap 'unset -n b; b=(9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "((: `a[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; trap 'unset -n b; b=(9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -a b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); declare -n c=b; trap 'unset -n b; b=(9)' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -- b\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "b: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "b: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"a\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "b: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "b: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"a[1]\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=d' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"d\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"7\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -n b=\"d[1]\"' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"d[1]\"\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n`d[1]': not a valid identifier\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\nb: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -ar b=(9)' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=1\ndeclare -ar b=([0]=\"9\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\nb: readonly variable\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf 0)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf 0)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n"
  },
  {
    "source": "a=(3 4); d=(5 6); declare -n c=b; trap 'unset -n b; declare -A b=([0]=9)' USR1; f(){ local -n b=\"c\" ref='b[$(kill -USR1 $$; printf tag)]'; read ref <<< 7; printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f; declare -p a d",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[\\$(kill -USR1 \\$\\$; printf tag)]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a d=([0]=\"5\" [1]=\"6\")\n",
    "stderr": "warning: b: circular name reference\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`read root selection: ${fixture.source}, restore=${restore}`, async () => {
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

for (const cancel of [null, 'KILL', 'TERM'] as const) test(`read reselects the root without replaying subscript effects, signal=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const values: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { values.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `a=(3 4); trap 'unset -n b; b=(9)' USR1; f(){ local -n b='a[1]' ref='b[$(kill -USR1 $$; index)]'; read ref <<< 7; record "${'${b[@]}'}"; }; f; record "${'${a[@]}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'substitution-enter') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 0);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { readRoot?: string }) => frame.readRoot !== undefined);
    assert.ok(index >= 0); assert.equal(saved.frames[index].readRoot, 'b');
    for (const readRoot of [undefined, null, 7, 'b[0]', { name: 'b' }]) {
      const invalid = JSON.parse(snapshot); invalid.frames[index].readRoot = readRoot;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[0].readRoot = 'b';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal(cancel, '0');
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, cancel === 'KILL' ? 137 : cancel === 'TERM' ? 143 : 0);
    assert.equal(effects, cancel ? 0 : 1);
    assert.deepEqual(values, cancel ? [] : [['7'], ['3', '4']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
