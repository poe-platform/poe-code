import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; no reference processes run in tests.
// The signal fixture delivers USR1 through the host instead of a native process id.
const cases = [
  {
    "source": "declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "BASH_LINENO=x; declare -p BASH_LINENO; f(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_LINENO=x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_LINENO; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "local: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local BASH_LINENO=x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "local: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -a BASH_LINENO=(a b); declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "f: BASH_LINENO: variable may not be assigned value\nlocal: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ unset BASH_LINENO; BASH_LINENO=x; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ local BASH_LINENO; unset BASH_LINENO; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "local: BASH_LINENO: variable may not be assigned value\nunset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_LINENO[@]\"; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ declare -g BASH_LINENO=x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_LINENO; BASH_LINENO=x; declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 1,
    "stdout": "",
    "stderr": "BASH_LINENO: readonly variable\n"
  },
  {
    "source": "f(){ declare -A BASH_LINENO; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ export BASH_LINENO=x; declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -ax BASH_LINENO=([0]=\"1\")\ndeclare -ax BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -i BASH_LINENO; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -n BASH_LINENO=target; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "unset BASH_LINENO; f(){ local BASH_LINENO=x; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\nlocal: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ trap 'declare -p BASH_LINENO' USR1; signal; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ (declare -p BASH_LINENO); x=$(declare -p BASH_LINENO); printf \"%s\\n\" \"$x\"; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; g(){ f | f; }; g",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; coproc f; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p BASH_LINENO; }; g(){ unset \"BASH_LINENO[0]\"; declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; g; declare -p BASH_LINENO; }; g(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ g; declare -p BASH_LINENO; }; g(){ unset \"BASH_LINENO[1]\"; declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ BASH_LINENO+=(x y); declare -p BASH_LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_LINENO=(x y); declare -p BASH_LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_LINENO[4]=x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_LINENO <<< \"x y\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v \"BASH_LINENO[0]\" x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_LINENO <<< \"x\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare +a BASH_LINENO; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -x BASH_LINENO; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "local: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; BASH_LINENO=x f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; BASH_LINENO=x eval f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; export BASH_LINENO; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -ax BASH_LINENO=([0]=\"1\")\ndeclare -ax BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "declare -p BASH_LINENO; declare -i BASH_LINENO; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\ndeclare -ai BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "declare -n BASH_LINENO=target; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": "declare: BASH_LINENO: reference variable cannot be an array\n"
  },
  {
    "source": "declare -A BASH_LINENO; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": "declare: BASH_LINENO: cannot convert indexed to associative array\n"
  },
  {
    "source": "declare -a BASH_LINENO=x; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "declare -g BASH_LINENO=x; f(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -i BASH_LINENO; declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -ai BASH_LINENO=([0]=\"1\")\ndeclare -ai BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -A BASH_LINENO; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: cannot convert indexed to associative array\n"
  },
  {
    "source": "f(){ declare -g -n BASH_LINENO=target; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "declare: BASH_LINENO: reference variable cannot be an array\n"
  },
  {
    "source": "declare +a BASH_LINENO; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": "declare: BASH_LINENO: cannot destroy array variables in this way\n"
  },
  {
    "source": "declare +A BASH_LINENO; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -p BASH_LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "local: BASH_LINENO: not found\n"
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; g(){ BASH_LINENO=x f; declare -p BASH_LINENO; }; g; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_LINENO=x; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "local: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ ((BASH_LINENO[0]=9)); declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ let \"BASH_LINENO[0]=9\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_LINENO; ref=x; printf -v ref x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_LINENO; unset ref; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "unset: ref: cannot unset\n"
  },
  {
    "source": "f(){ readonly BASH_LINENO; g; declare -p BASH_LINENO; }; g(){ declare -p BASH_LINENO; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -ar BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -ar BASH_LINENO=([0]=\"1\")\ndeclare -ar BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset BASH_LINENO; return 3; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ g; }; g(){ return 3; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ (unset BASH_LINENO); declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ for BASH_LINENO in a b; do declare -p BASH_LINENO; done; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ read BASH_LINENO <<< x; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t -C 'declare -p BASH_LINENO; :' -c 1 values <<< x; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_LINENO=(a); }; f || printf ok",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ (BASH_LINENO=(a)); declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a BASH_LINENO=(); declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "f: BASH_LINENO: variable may not be assigned value\nlocal: BASH_LINENO: variable may not be assigned value\n"
  },
  {
    "source": "f(){ BASH_LINENO[4]=x; g; declare -p BASH_LINENO; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_LINENO[*]\"; declare -p BASH_LINENO; g; }; g(){ declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"1\" [1]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "x=(a); declare +a x; declare -p x",
    "status": 0,
    "stdout": "declare -a x=([0]=\"a\")\n",
    "stderr": "declare: x: cannot destroy array variables in this way\n"
  },
  {
    "source": "declare +a x; declare -p x",
    "status": 0,
    "stdout": "declare -- x\n",
    "stderr": ""
  },
  {
    "source": "x=hi; declare +A x; declare -p x",
    "status": 0,
    "stdout": "declare -- x=\"hi\"\n",
    "stderr": ""
  },
  {
    "source": "declare -A x=([a]=b); declare +A x; declare -p x",
    "status": 0,
    "stdout": "declare -A x=([a]=\"b\" )\n",
    "stderr": "declare: x: cannot destroy array variables in this way\n"
  },
  {
    "source": "f(){ select BASH_LINENO in x; do declare -p BASH_LINENO; break; done; declare -p BASH_LINENO; }; f <<< 1",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; select BASH_LINENO in x; do declare -p BASH_LINENO; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "unset: BASH_LINENO: cannot unset\n1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; printf \"%s\\n\" \"${BASH_LINENO:=x}\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ read BASH_LINENO <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; read BASH_LINENO <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_LINENO[@]\"; return 3; }; f; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=()\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ BASH_LINENO=x eval 'unset BASH_LINENO'; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ BASH_LINENO=x g; declare -p BASH_LINENO; }; g(){ unset BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; BASH_LINENO=x mapfile -t -C f -c 1 values <<< x; declare -p BASH_LINENO",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\ndeclare -a BASH_LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_LINENO <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v BASH_LINENO x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_LINENO <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; ((BASH_LINENO=9)); printf \"%s\\n\" \"$?\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_LINENO[0]\"; printf -v BASH_LINENO x; printf \"%s\\n\" \"$?\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ for BASH_LINENO in a; do :; done; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_LINENO; unset BASH_LINENO; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -ar BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ readonly BASH_LINENO; unset \"BASH_LINENO[0]\"; declare -p BASH_LINENO; }; f",
    "status": 0,
    "stdout": "declare -ar BASH_LINENO=([0]=\"1\")\n",
    "stderr": "unset: BASH_LINENO: cannot unset\n"
  },
  {
    "source": "f(){ declare -n ref=BASH_LINENO; for ref in a; do declare -p BASH_LINENO; done; }; f",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_LINENO; select ref in a; do declare -p BASH_LINENO; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "1) a\n#? "
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nf",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\ng(){\n f \\\narg;\n};\n\ng",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\" [1]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; }; g(){ f <<EOF\nx\nEOF\n};\ng",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\" [1]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\ng(){ f \"first\nlast\"; };\ng",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval \"f\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\ng(){ eval \"f\"; };\n\ng",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"2\" [1]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\nshopt -s expand_aliases\nalias a='f\nf'\na",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\nprintf \"%s\\n\" \"$(\nf\n)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"2\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\ng(){ f; };\ng | g",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"2\" [1]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n(f)&\nwait",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"2\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\ntrap f EXIT\n:",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"1\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\nf\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nf\n\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"`\nf`\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"`\n\nf`\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"`f\nf`\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f; f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f\n\n# comment\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f \"one\ntwo\"\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f \\\nx\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(if f; then f; else f; fi)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(if f\nthen\n f\nfi)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(for x in a b; do f; done)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(while f; do f; break; done)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(case x in x) f;; esac)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$({ f; f; })\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$( (f; f))\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(g(){ f; }; g)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(g(){\nf\n};\ng)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\" [1]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f | f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f && f || f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(f <<EOF\nx\nEOF\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(eval \"f\"\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(printf \"%s\\n\" \"$(f)\"\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(printf \"%s\\n\" \"$(\nf\nf)\"\nf)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f; f'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f\n\n# comment\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f \"one\ntwo\"\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f \\\nx\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'if f; then f; else f; fi'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'if f\nthen\n f\nfi'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"8\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'for x in a b; do f; done'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'while f; do f; break; done'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'case x in x) f;; esac'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval '{ f; f; }'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval '(f; f)'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'g(){ f; }; g'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\" [1]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'g(){\nf\n};\ng'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\" [1]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f | f'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f && f || f'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\ndeclare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'f <<EOF\nx\nEOF\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'eval \"f\"\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'printf \"%s\\n\" \"$(f)\"\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\ndeclare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'printf \"%s\\n\" \"$(\nf\nf)\"\nf'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"7\")\ndeclare -a BASH_LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nf \\\n",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nf # comment\n",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nf \"$(\n:\n)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nf <(\nf\n)",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "source <(printf '%s\\n' '' 'g(){ declare -p BASH_LINENO; };' 'f(){' ' g' '};' 'f');\n\nf",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\" [1]=\"6\" [2]=\"1\")\ndeclare -a BASH_LINENO=([0]=\"4\" [1]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\neval 'printf \"%s\\n\" \"$(\nf\nf\n)\"'",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\nshopt -s expand_aliases\nalias a='f\nf'\nprintf \"%s\\n\" \"$(\na\na\n)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\ndeclare -a BASH_LINENO=([0]=\"5\")\ndeclare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){\n declare -p BASH_LINENO\n};\nf \\\n\n",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){\n declare -p BASH_LINENO\n};\nf $(\n: \n)",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%.0s%s\\n\" <(\n:\n) \"$(f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"3\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\n{\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done\n} <<<\"$(f)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(f)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(\nf\nf\n)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"9\")\ndeclare -a BASH_LINENO=([0]=\"10\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(f)\nEOF\n)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(f)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n\n$(f)\nEOF",
    "status": 0,
    "stdout": "\ndeclare -a BASH_LINENO=([0]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n\n\n$(f)\nEOF",
    "status": 0,
    "stdout": "\n\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(\nf)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(\n\nf)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(f\n\nf)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\")\ndeclare -a BASH_LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(f)\n$(f)\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"6\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n`\nf`\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nprintf \"%s\\n\" \"`\nf`\"\n)\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"4\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(printf \"%s\\n\" \"$(\nf\n)\")\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done <<EOF\n$(printf \"%s\\n\" \"`\nf\n`\")\nEOF",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"8\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done < <(f))\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done < <(\nf))\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"5\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_LINENO; };\n\nprintf \"%s\\n\" \"$(\n\nwhile IFS= read -r line; do printf \"%s\\n\" \"$line\"; done < <(\n\nf\n\nf))\"",
    "status": 0,
    "stdout": "declare -a BASH_LINENO=([0]=\"6\")\ndeclare -a BASH_LINENO=([0]=\"7\")\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`line stack ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 4096 } });
  try {
    for (let count = 0; count < 2000; count++) {
      const event = await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
