import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[2]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr['2']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[\"2\"]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[$x]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr['$x']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[\"$x\"]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[\\2]}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "\\2: syntax error: operand expected (error token is \"\\2\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[$(printf 2)]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr['$(printf side >&2; printf 2)']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "side'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[\"$(printf side >&2; printf 2)\"]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr['[']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'[': syntax error: operand expected (error token is \"'['\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[']']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "']': syntax error: operand expected (error token is \"']'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[$'2']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr['nested[slot]']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'nested[slot]': syntax error: operand expected (error token is \"'nested[slot]'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[nested[slot]]}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); : {arr[$'$(printf side >&2; printf 2)']}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "side'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[2]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\''2'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[\"2\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[$x]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\''$x'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[\"$x\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[\\2]'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "\\2: syntax error: operand expected (error token is \"\\2\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[$(printf 2)]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "side'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[\"$(printf side >&2; printf 2)\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\''['\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'[': syntax error: operand expected (error token is \"'['\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\'']'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "']': syntax error: operand expected (error token is \"']'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[$'\\''2'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "$'2': syntax error: operand expected (error token is \"$'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr['\\''nested[slot]'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "'nested[slot]': syntax error: operand expected (error token is \"'nested[slot]'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[nested[slot]]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); declare -n fd='arr[$'\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "",
    "stderr": "side$'2': syntax error: operand expected (error token is \"$'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[2]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\''2'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[\"2\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[$x]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\''$x'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[\"$x\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[\\2]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "\\2: syntax error: operand expected (error token is \"\\2\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[$(printf 2)]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "side'2': syntax error: operand expected (error token is \"'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[\"$(printf side >&2; printf 2)\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\''['\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "'[': syntax error: operand expected (error token is \"'['\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\'']'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "']': syntax error: operand expected (error token is \"']'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[$'\\''2'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "$'2': syntax error: operand expected (error token is \"$'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr['\\''nested[slot]'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "'nested[slot]': syntax error: operand expected (error token is \"'nested[slot]'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[nested[slot]]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); arr=(old); f(){ local -n fd='arr[$'\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "",
    "stderr": "side$'2': syntax error: operand expected (error token is \"$'2'\")\n",
    "status": 1
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[2]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr['2']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[\"2\"]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[$x]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr['$x']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$x\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[\"$x\"]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[\\2]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[$(printf 2)]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr['$(printf side >&2; printf 2)']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[\"$(printf side >&2; printf 2)\"]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr['[']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"[\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[']']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[$'2']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr['nested[slot]']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[nested[slot]]}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); : {arr[$'$(printf side >&2; printf 2)']}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[2]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\''2'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[\"2\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[$x]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\''$x'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$x\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[\"$x\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[\\2]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[$(printf 2)]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[\"$(printf side >&2; printf 2)\"]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\''['\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"[\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\'']'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[$'\\''2'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$2\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr['\\''nested[slot]'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[nested[slot]]'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); declare -n fd='arr[$'\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[2]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\''2'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[\"2\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[$x]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\''$x'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$x\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[\"$x\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[\\2]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[$(printf 2)]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[\"$(printf side >&2; printf 2)\"]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\''['\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"[\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\'']'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[$'\\''2'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$2\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr['\\''nested[slot]'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[nested[slot]]'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"nested[slot]\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=2; declare -A nested=([slot]=2); declare -A arr=([slot]=old); f(){ local -n fd='arr[$'\\''$(printf side >&2; printf 2)'\\'']'; : {fd}<<< text; declare -p arr; }; f",
    "stdout": "declare -A arr=([slot]=\"old\" [\"\\$\\$(printf side >&2; printf 2)\"]=\"10\" )\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor indexed quoting ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
