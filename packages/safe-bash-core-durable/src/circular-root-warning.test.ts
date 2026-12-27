import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results, including warning order around subscript effects.
const cases = [
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[0]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[0]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nb: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[-1]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nb: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -- b\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -- b\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: removing nameref attribute\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; declare -n b=c ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=c ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nb[@]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: removing nameref attribute\nmarker\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: removing nameref attribute\nmarker\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=1\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=1\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nb: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nwarning: b: removing nameref attribute\nmarker\n"
  },
  {
    "source": "declare -n c=b; declare -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nb: bad array subscript\nwarning: b: removing nameref attribute\nmarker\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nmarker\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nmarker\nb[$(printf marker\\\\n >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=1\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=1\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nb: bad array subscript\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- 0)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nwarning: b: circular name reference\nmarker\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b; f(){ local -n b=c ref='b[$(printf marker\\\\n >&2; printf -- -1)]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; }; f",
    "status": 0,
    "stdout": "status=0\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\nb: bad array subscript\nwarning: b: circular name reference\nmarker\nb[$(printf marker\\\\n >&2; printf -- -1)]: bad array subscript\n"
  },
  {
    "source": "trap 'unset -n b; b=(9)' USR1; declare -n c=b; f(){ local -n b=c ref='b[$(kill -USR1 $$; printf marker\\\\n >&2; printf 0)]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b; }; f",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"9\")\n",
    "stderr": "warning: b: circular name reference\nmarker\nwarning: b: circular name reference\n"
  },
  {
    "source": "trap 'unset -n b; b=(9)' USR1; declare -n c=b; f(){ local -n b=c ref='b[$(kill -USR1 $$; printf marker\\\\n >&2; printf 0)]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -a b=([0]=\"9\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nmarker\n"
  },
  {
    "source": "declare -n c=b b=c; declare -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=b b=c; declare -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n c=b b=c; declare -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n c=b b=c; f(){ local -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=d d=c b=c; declare -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b; declare -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -n b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n b; declare -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b; declare -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n b; f(){ local -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -nr c=b b=c; declare -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -nr b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -nr c=b b=c; declare -n ref='b[0]'; ((ref=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -r b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\nb: readonly variable\n"
  },
  {
    "source": "declare -nr c=b b=c; declare -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -r b\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nwarning: b: removing nameref attribute\nb: readonly variable\n"
  },
  {
    "source": "declare -nr c=b b=c; f(){ local -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -nr b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\n"
  },
  {
    "source": "declare -n c=d d=c b=c; declare -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n c=d d=c b=c; declare -n ref='b[0]'; ((ref+=7)); printf 'status=%s\\n' \"$?\"; declare -p b ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\n",
    "stderr": "warning: b: removing nameref attribute\n"
  },
  {
    "source": "declare -n c=d d=c b=c; f(){ local -n ref='b[0]'; ((x=ref)); printf 'status=%s\\n' \"$?\"; declare -p b ref; }; f",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`circular root warnings: ${fixture.source}, restore=${restore}`, async () => {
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

for (const cancel of [null, 'TERM', 'KILL'] as const) test(`retained circular warnings survive recovery and cancellation: ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'index', async execute(context) {
    effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 };
  } }]);
  const source = "declare -n c=b; f(){ local -n b=c ref='b[$(index)]'; ((ref=7)); }; f";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'substitution-enter') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 0);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { rootWarnings?: string[] }) => frame.rootWarnings !== undefined);
    assert.ok(index >= 0); assert.deepEqual(saved.frames[index].rootWarnings, ['b']);
    for (const rootWarnings of [[], 'b', [null], [7], ['b[0]'], ['']]) {
      const invalid = JSON.parse(snapshot); invalid.frames[index].rootWarnings = rootWarnings;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[0].rootWarnings = ['b'];
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal(cancel, '0');
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, cancel === 'KILL' ? 137 : cancel === 'TERM' ? 143 : 0);
    assert.equal(effects, cancel ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'warning: b: circular name reference\n'.repeat(cancel ? 1 : 2));
  } finally { await fs.destroy(); }
});
