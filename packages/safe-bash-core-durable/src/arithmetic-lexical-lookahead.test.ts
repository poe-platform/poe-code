import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:1:i+=10\n", "stderr": "let: arr[i++] 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:i+=10\n", "stderr": "let: x 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x++ ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:10:11\n", "stderr": "let: x++ [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:1:i+=10\n", "stderr": "let: arr[i++] next 3.5: syntax error in expression (error token is \"next 3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '0 && arr[i++] ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 0 && arr[i++] [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 09'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 09: value too great for base (error token is \"09\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 2#3'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 2#3: value too great for base (error token is \"2#3\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 65#1'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 65#1: invalid arithmetic base (error token is \"65#1\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 0xgg'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 0xgg: value too great for base (error token is \"0xgg\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 1#2'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 1#2: invalid arithmetic base (error token is \"1#2\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 2#'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 2#: invalid integer constant (error token is \"2#\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] 3.5'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] 3.5: syntax error in expression (error token is \"3.5\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] @'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] @: syntax error: invalid arithmetic operator (error token is \"@\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let '1 || arr[i++] ['; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: 1 || arr[i++] [: syntax error: invalid arithmetic operator (error token is \"[\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x [0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x [0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x [i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x [i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x [\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x [\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\t[0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\t[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\t[i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\t[i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\t[\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\t[\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\n[0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\n[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\n[i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\n[i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'x\n[\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: x\n[\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next [0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next [0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next [i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next [i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next [\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next [\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\t[0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\t[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\t[i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\t[i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\t[\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\t[\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\n[0]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\n[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\n[i++]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\n[i++]: syntax error: invalid arithmetic operator (error token is \"[i++]\")\n", "status": 0},
  {"source": "i=0; x='i+=10'; arr=(4); let 'arr[i++] next\n[\"open\"]'; printf '%s:%s:%s\\n' \"$?\" \"$i\" \"$x\"", "stdout": "1:0:i+=10\n", "stderr": "let: arr[i++] next\n[\"open\"]: syntax error: invalid arithmetic operator (error token is \"[\"open\"]\")\n", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`arithmetic lexical lookahead ${index}, restore=${restore}`, async () => {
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
