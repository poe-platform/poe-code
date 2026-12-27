import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { mkdirFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. Reference processes are never run by the tests.
const fixtures = [
  {
    "source": "printf -v x \"%s\" value; declare -p x",
    "stdout": "declare -- x=\"value\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -vx \"%s\" value; declare -p x",
    "stdout": "declare -- x=\"value\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; printf -v x \"a%nb\" n; declare -p x n",
    "stdout": "declare -- x=\"ab\"\ndeclare -- n=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"a%nb\\n\" n; declare -p n",
    "stdout": "ab\ndeclare -- n=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(one two); printf -v \"x[1]\" \"%s\" changed; declare -p x",
    "stdout": "declare -a x=([0]=\"one\" [1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(one two); i=0; printf -v \"x[i++]\" \"%s\" changed; declare -p x i",
    "stdout": "declare -a x=([0]=\"changed\" [1]=\"two\")\ndeclare -- i=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x; printf -v x \"%s\" 1+2; declare -p x",
    "stdout": "declare -i x=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "readonly x=old; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x",
    "stdout": "status:1\ndeclare -r x=\"old\"\n",
    "stderr": "bash: line 1: x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"10\"\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=old; value=$(printf -v x \"%s\" child; printf \"%s\" \"$x\"); declare -p x value",
    "stdout": "declare -- x=\"old\"\ndeclare -- value=\"child\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v \"bad[\" \"%s\" value; printf \"status:%s\\n\" \"$?\"",
    "stdout": "status:2\n",
    "stderr": "bash: line 1: printf: `bad[': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "printf -v x \"%s\" \"$(printf value)\"; declare -p x",
    "stdout": "declare -- x=\"value\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -a y=([1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"old\"\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"old\"\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\" [1]=\"more\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\" [1]=\"more\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -a y=([1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([0]=\"changed\" [key]=\"old\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([0]=\"changed\" [key]=\"old\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([key]=\"old\" )\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([key]=\"old\" )\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([-1]=\"changed\" [key]=\"old\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -A x=([key]=\"old\" )\ndeclare -a y=([1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -A x=([key]=\"old\" )\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=old); x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -A x=([key]=\"old\" )\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i x=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i x=\"5\"\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i x=\"5\"\ndeclare -- y=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -ai x=([0]=\"0\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i x=\"5\"\ndeclare -a y=([1]=\"changed\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -i x=\"5\"\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -i x=\"5\"\ndeclare -- y=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\")\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"changed\")\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"3\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"changed\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:1\ndeclare -- x=\"old\"\ndeclare -n y=\"x[1]\"\n",
    "stderr": "/bin/bash: line 1: printf: `x[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -a x=([0]=\"old\" [1]=\"3\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -a x=([0]=\"old\" [1]=\"3\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; x=tmp printf -v x \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"changed\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; x=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; y=tmp printf -v y \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; printf -v \"x[-1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"changed\")\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; printf -v \"y[1]\" \"%s\" changed; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"changed\")\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"3\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=x; declare -n z=y; x=tmp printf \"abc%n\" y; printf \"status:%s\\n\" \"$?\"; declare -p x y 2>/dev/null; :",
    "stdout": "abcstatus:0\ndeclare -- x=\"old\"\ndeclare -n y=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[0]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"7\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[-1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[-1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=old; declare -n y=\"x[a]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[a]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); declare -n y=\"x[0]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\" [1]=\"more\")\ndeclare -n y=\"x[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); declare -n y=\"x[1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"old\" [1]=\"7\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); declare -n y=\"x[-1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\" [1]=\"more\")\ndeclare -n y=\"x[-1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); declare -n y=\"x[a]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\" [1]=\"more\")\ndeclare -n y=\"x[a]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=old [0]=zero); declare -n y=\"x[0]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=old [0]=zero); declare -n y=\"x[-1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[-1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=old [0]=zero); declare -n y=\"x[a]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -a x=([0]=\"7\")\ndeclare -n y=\"x[a]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; declare -n y=\"x[0]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -ai x=([0]=\"7\")\ndeclare -n y=\"x[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; declare -n y=\"x[1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -ai x=([0]=\"5\" [1]=\"7\")\ndeclare -n y=\"x[1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; declare -n y=\"x[-1]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -ai x=([0]=\"7\")\ndeclare -n y=\"x[-1]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; declare -n y=\"x[a]\"; x=tmp printf -v y \"%s\" 7; printf \"status:%s\\n\" \"$?\"; declare -p x y",
    "stdout": "status:0\ndeclare -ai x=([0]=\"7\")\ndeclare -n y=\"x[a]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x 'a%cb%n' '' n; declare -p x n",
    "stdout": "declare -- x=\"a\"\ndeclare -- n=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x 'a%s%ntail' b 'bad[1]'; printf 'status:%s\\n' \"$?\"; declare -p x",
    "stdout": "status:1\ndeclare -- x=\"ab\"\n",
    "stderr": "/bin/bash: line 1: printf: `bad[1]': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "readonly n=old; printf -v x 'a%nb' n; printf 'status:%s\\n' \"$?\"; declare -p x n",
    "stdout": "status:0\ndeclare -- x=\"ab\"\ndeclare -r n=\"old\"\n",
    "stderr": "/bin/bash: line 1: n: readonly variable\n",
    "status": 0
  },
  {
    "source": "printf -v x 'a%s%n:%s%n!' bc n d m e k; declare -p x n m k",
    "stdout": "declare -- x=\"abc:d!ae:!\"\ndeclare -- n=\"3\"\ndeclare -- m=\"5\"\ndeclare -- k=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x -v y '%s' value; declare -p y; printf '<%s>\\n' \"${x-unset}\"",
    "stdout": "declare -- y=\"value\"\n<unset>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x -- '-%s' value; declare -p x",
    "stdout": "declare -- x=\"-value\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x '%b' 'a\\cb'; declare -p x",
    "stdout": "declare -- x=\"a\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "i=0; readonly a=old; printf -v 'a[i++]' '%s' new; printf 'status:%s\\n' \"$?\"; declare -p a i",
    "stdout": "status:1\ndeclare -r a=\"old\"\ndeclare -- i=\"1\"\n",
    "stderr": "/bin/bash: line 1: a: readonly variable\n",
    "status": 0
  },
  {
    "source": "i=0; a=(old); printf -v 'a[$(printf 1)]' '%s' new; declare -p a i",
    "stdout": "declare -a a=([0]=\"old\" [1]=\"new\")\ndeclare -- i=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A a=([key]=old); key=key; printf -v 'a[$key]' '%s' new; declare -p a",
    "stdout": "declare -A a=([key]=\"new\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A a=(); printf -v 'a[@]' '%s' new; declare -p a",
    "stdout": "declare -A a=([\"@\"]=\"new\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(old); printf -v 'a[@]' '%s' new; printf 'status:%s\\n' \"$?\"; declare -p a",
    "stdout": "status:1\ndeclare -a a=([0]=\"old\")\n",
    "stderr": "/bin/bash: line 1: a[@]: bad array subscript\n",
    "status": 0
  },
  {
    "source": "i=0; printf -v 'a[i++]' 'a%n' i; declare -p a i",
    "stdout": "declare -a a=([1]=\"a\")\ndeclare -- i=\"2\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=before; declare -n n=x; printf -v n '%s%n' new n; declare -p x n",
    "stdout": "declare -- x=\"new\"\ndeclare -n n=\"x\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(old more); x=tmp printf -v 'x[1]' '%s' new; declare -p x",
    "stdout": "declare -a x=([0]=\"old\" [1]=\"new\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=5; x=tmp printf -v x '%s' 2+3; declare -p x",
    "stdout": "declare -i x=\"5\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x 'prefix%y'; printf 'status:%s\\n' \"$?\"; declare -p x",
    "stdout": "status:1\ndeclare -- x=\"prefix\"\n",
    "stderr": "/bin/bash: line 1: printf: `y': invalid format character\n",
    "status": 0
  },
  {
    "source": "printf -v x ''; declare -p x",
    "stdout": "declare -- x=\"\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf -v x '%d' 08; printf 'status:%s\\n' \"$?\"; declare -p x",
    "stdout": "status:1\ndeclare -- x=\"0\"\n",
    "stderr": "/bin/bash: line 1: printf: 08: invalid octal number\n",
    "status": 0
  },
  {
    "source": "declare -n n; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -n n\n",
    "stderr": "/bin/bash: line 1: printf: `1': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "declare -n n; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n\ndeclare -- out=\"ab\"\n",
    "stderr": "/bin/bash: line 1: printf: `1': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "declare -n n; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"value\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n n=m; declare -n m=n; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -n n=\"m\"\ndeclare -n m=\"n\"\n",
    "stderr": "/bin/bash: line 1: warning: n: circular name reference\n/bin/bash: line 1: warning: n: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n n=m; declare -n m=n; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"m\"\ndeclare -n m=\"n\"\ndeclare -- out=\"ab\"\n",
    "stderr": "/bin/bash: line 1: warning: n: circular name reference\n/bin/bash: line 1: warning: n: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n n=m; declare -n m=n; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:1\ndeclare -n n=\"m\"\ndeclare -n m=\"n\"\n",
    "stderr": "/bin/bash: line 1: warning: n: circular name reference\n",
    "status": 0
  },
  {
    "source": "n=old; readonly n; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -r n=\"old\"\n",
    "stderr": "/bin/bash: line 1: n: readonly variable\n",
    "status": 0
  },
  {
    "source": "n=old; readonly n; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -r n=\"old\"\ndeclare -- out=\"ab\"\n",
    "stderr": "/bin/bash: line 1: n: readonly variable\n",
    "status": 0
  },
  {
    "source": "n=old; readonly n; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:1\ndeclare -r n=\"old\"\n",
    "stderr": "/bin/bash: line 1: n: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -i n; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -i n=\"1\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i n; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i n=\"1\"\ndeclare -- out=\"ab\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i n; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -i n=\"0\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[1]\"; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -n n=\"a[1]\"\ndeclare -a a=([0]=\"old\" [1]=\"1\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[1]\"; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"a[1]\"\ndeclare -a a=([0]=\"old\" [1]=\"1\")\ndeclare -- out=\"ab\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[1]\"; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"a[1]\"\ndeclare -a a=([0]=\"old\" [1]=\"value\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[@]\"; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -n n=\"a[@]\"\ndeclare -a a=([0]=\"old\")\n",
    "stderr": "/bin/bash: line 1: a[@]: bad array subscript\n",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[@]\"; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"a[@]\"\ndeclare -a a=([0]=\"old\")\ndeclare -- out=\"ab\"\n",
    "stderr": "/bin/bash: line 1: a[@]: bad array subscript\n",
    "status": 0
  },
  {
    "source": "a=(old); declare -n n=\"a[@]\"; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:1\ndeclare -n n=\"a[@]\"\ndeclare -a a=([0]=\"old\")\n",
    "stderr": "/bin/bash: line 1: a[@]: bad array subscript\n",
    "status": 0
  },
  {
    "source": "a=old; readonly a; i=0; declare -n n=\"a[i++]\"; printf \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "abstatus:0\ndeclare -n n=\"a[i++]\"\ndeclare -r a=\"old\"\ndeclare -- i=\"1\"\n",
    "stderr": "/bin/bash: line 1: a: readonly variable\n",
    "status": 0
  },
  {
    "source": "a=old; readonly a; i=0; declare -n n=\"a[i++]\"; printf -v out \"a%nb\" n; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:0\ndeclare -n n=\"a[i++]\"\ndeclare -r a=\"old\"\ndeclare -- out=\"ab\"\ndeclare -- i=\"1\"\n",
    "stderr": "/bin/bash: line 1: a: readonly variable\n",
    "status": 0
  },
  {
    "source": "a=old; readonly a; i=0; declare -n n=\"a[i++]\"; printf -v n \"%s\" value; printf \"status:%s\\n\" \"$?\"; declare -p n m a out i 2>/dev/null; :",
    "stdout": "status:1\ndeclare -n n=\"a[i++]\"\ndeclare -r a=\"old\"\ndeclare -- i=\"1\"\n",
    "stderr": "/bin/bash: line 1: a: readonly variable\n",
    "status": 0
  },
  {
    "source": " f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": " f(){ local -i x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": " f(){ local -r x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=1; f(){ local -i x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=1; f(){ local -r x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=(one two); f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\" [1]=\"two\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=(one two); f(){ local -i x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\" [1]=\"two\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=(one two); f(){ local -r x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\" [1]=\"two\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -i x=1; f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -i x=\"0\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -i x=1; f(){ local -i x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -i x=\"0\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -i x=1; f(){ local -r x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -i x=\"0\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=one); f(){ local x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -A x=([0]=\"changed\" [a]=\"one\" )\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=one); f(){ local -i x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -A x=([0]=\"changed\" [a]=\"one\" )\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -A x=([a]=one); f(){ local -r x=10; g(){ local -n x=x; printf -v x \"%s\" changed; }; g; printf 'local:%s\\n' \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -A x=([0]=\"changed\" [a]=\"one\" )\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  }
];

for (const fixture of fixtures) for (const restore of [false, true]) test(`printf assignments ${restore ? 'restored' : 'continuous'}: ${fixture.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  await mkdirFusePath(fs, '/dev');
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, JSON.parse(JSON.stringify(execution.snapshot())), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(Buffer.from(execution.result.stdout).toString(), fixture.stdout);
    assert.equal(execution.result.exitCode, fixture.status);
    const stderr = Buffer.from(execution.result.stderr).toString();
    if (!fixture.stderr) assert.equal(stderr, '');
    else {
      const diagnostic = ['readonly variable', 'circular name reference', 'not a valid identifier', 'bad array subscript', 'invalid format character'].find(message => fixture.stderr.includes(message));
      assert.ok(diagnostic ? stderr.includes(diagnostic) : stderr.length > 0, stderr);
    }
  } finally { await fs.destroy(); }
});
