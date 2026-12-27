import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; no reference processes run in tests.
const cases = [
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((f; f))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "f; f: syntax error: invalid arithmetic operator (error token is \"; f\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1;2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1 2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a b))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "a b: syntax error in expression (error token is \"b\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1 @ 2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1 @ 2: syntax error: invalid arithmetic operator (error token is \"@ 2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1:2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1]))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$(((1;2)))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "(1;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1.2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1.2: syntax error: invalid arithmetic operator (error token is \".2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1\\2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1\\2: syntax error: invalid arithmetic operator (error token is \"\\2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1[0]))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1(2)))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1(2): syntax error in expression (error token is \"(2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1!2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1!2: syntax error in expression (error token is \"!2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1~2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1~2: syntax error in expression (error token is \"~2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1{2}))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "1{2}: syntax error: invalid arithmetic operator (error token is \"{2}\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a++ ;2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a++ ;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a=1;2))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "a=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a++ 2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a++ 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a++ :2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a++ :2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$(((a++;2)))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "(a++;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a=1 2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a=1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a=1:2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a=1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a=1]))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "a=1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((a++ + 1;2))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "a++ + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((0 && (a++ ;2)))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "0 && (a++ ;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((1 ? a++ : 2;3))\"",
    "status": 1,
    "stdout": "a=1\n",
    "stderr": "1 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; : \"$((0 ? a++ : 2;3))\"",
    "status": 1,
    "stdout": "a=0\n",
    "stderr": "0 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((f; f)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: f; f: syntax error: invalid arithmetic operator (error token is \"; f\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1;2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1 2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a b)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: a b: syntax error in expression (error token is \"b\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1 @ 2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1 @ 2: syntax error: invalid arithmetic operator (error token is \"@ 2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1:2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1])); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; (((1;2))); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: (1;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1.2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1.2: syntax error: invalid arithmetic operator (error token is \".2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1\\2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1\\2: syntax error: invalid arithmetic operator (error token is \"\\2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1[0])); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1(2))); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1(2): syntax error in expression (error token is \"(2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1!2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1!2: syntax error in expression (error token is \"!2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1~2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1~2: syntax error in expression (error token is \"~2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1{2})); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 1{2}: syntax error: invalid arithmetic operator (error token is \"{2}\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a++ ;2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a++ ;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a=1;2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: a=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a++ 2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a++ 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a++ :2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a++ :2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; (((a++;2))); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: (a++;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a=1 2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a=1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a=1:2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a=1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a=1])); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: a=1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((a++ + 1;2)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: a++ + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((0 && (a++ ;2))); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 0 && (a++ ;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((1 ? a++ : 2;3)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "((: 1 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; ((0 ? a++ : 2;3)); printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "((: 0 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'f; f'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: f; f: syntax error: invalid arithmetic operator (error token is \"; f\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1;2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1 2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a b'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: a b: syntax error in expression (error token is \"b\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1 @ 2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1 @ 2: syntax error: invalid arithmetic operator (error token is \"@ 2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1:2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1]'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '(1;2)'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: (1;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1.2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1.2: syntax error: invalid arithmetic operator (error token is \".2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1\\2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1\\2: syntax error: invalid arithmetic operator (error token is \"\\2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1[0]'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1[0]: syntax error: invalid arithmetic operator (error token is \"[0]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1(2)'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1(2): syntax error in expression (error token is \"(2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1!2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1!2: syntax error in expression (error token is \"!2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1~2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1~2: syntax error in expression (error token is \"~2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1{2}'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 1{2}: syntax error: invalid arithmetic operator (error token is \"{2}\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a++ ;2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a++ ;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a=1;2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: a=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a++ 2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a++ 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a++ :2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a++ :2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '(a++;2)'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: (a++;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a=1 2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a=1 2: syntax error in expression (error token is \"2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a=1:2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a=1:2: syntax error in expression (error token is \":2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a=1]'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: a=1]: syntax error: invalid arithmetic operator (error token is \"]\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let 'a++ + 1;2'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: a++ + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '0 && (a++ ;2)'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 0 && (a++ ;2): syntax error: invalid arithmetic operator (error token is \";2)\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '1 ? a++ : 2;3'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=1\n",
    "stderr": "let: 1 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; trap 'printf \"a=%s\\n\" \"$a\"' EXIT; let '0 ? a++ : 2;3'; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=1\na=0\n",
    "stderr": "let: 0 ? a++ : 2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((++a;2))\"",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "++a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((++a;2))",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "((: ++a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let '++a;2'",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "let: ++a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((--a;2))\"",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "--a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((--a;2))",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "((: --a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let '--a;2'",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "let: --a;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((a+=1;2))\"",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "a+=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((a+=1;2))",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "((: a+=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let 'a+=1;2'",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "let: a+=1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$(((a=1);2))\"",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "(a=1);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; (((a=1);2))",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "((: (a=1);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let '(a=1);2'",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "let: (a=1);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$(((a++);2))\"",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "(a++);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; (((a++);2))",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "((: (a++);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let '(a++);2'",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "let: (a++);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((++a + 1;2))\"",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "++a + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((++a + 1;2))",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "((: ++a + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let '++a + 1;2'",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "let: ++a + 1;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((a++ + b++;2))\"",
    "status": 1,
    "stdout": "a=1 b=1\n",
    "stderr": "a++ + b++;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((a++ + b++;2))",
    "status": 1,
    "stdout": "a=1 b=1\n",
    "stderr": "((: a++ + b++;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let 'a++ + b++;2'",
    "status": 1,
    "stdout": "a=1 b=1\n",
    "stderr": "let: a++ + b++;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((a=++b;2))\"",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "a=++b;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((a=++b;2))",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "((: a=++b;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let 'a=++b;2'",
    "status": 1,
    "stdout": "a=0 b=0\n",
    "stderr": "let: a=++b;2: syntax error: invalid arithmetic operator (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((a=(++b);2))\"",
    "status": 1,
    "stdout": "a=0 b=1\n",
    "stderr": "a=(++b);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((a=(++b);2))",
    "status": 1,
    "stdout": "a=0 b=1\n",
    "stderr": "((: a=(++b);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let 'a=(++b);2'",
    "status": 1,
    "stdout": "a=0 b=1\n",
    "stderr": "let: a=(++b);2: syntax error: operand expected (error token is \";2\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; : \"$((a=1, b=2;3))\"",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "a=1, b=2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; ((a=1, b=2;3))",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "((: a=1, b=2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  },
  {
    "source": "a=0; b=0; trap 'printf \"a=%s b=%s\\n\" \"$a\" \"$b\"' EXIT; let 'a=1, b=2;3'",
    "status": 1,
    "stdout": "a=1 b=0\n",
    "stderr": "let: a=1, b=2;3: syntax error: invalid arithmetic operator (error token is \";3\")\n"
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`arithmetic syntax diagnostics ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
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
