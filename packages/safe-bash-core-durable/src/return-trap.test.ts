import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f; printf after",
    "stdout": "bodyafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:1",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:7",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { exit 7; }; f; printf after",
    "stdout": "",
    "stderr": "",
    "status": 7,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f; f; trap -p RETURN",
    "stdout": "bodybodytrap -- 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN\n",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { g; }; g() { printf body; }; f",
    "stdout": "body",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "sourcedR:0:;A:3",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { source /dev/stdin; }; f; printf after",
    "stdout": "sourcedafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap 'printf I' RETURN; printf body; }; f; trap -p RETURN; printf after",
    "stdout": "bodyItrap -- 'printf I' RETURN\nafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap - RETURN; printf body; }; f; trap -p RETURN",
    "stdout": "bodytrap -- 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN\n",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap \"\" RETURN; printf body; }; f; trap -p RETURN",
    "stdout": "bodytrap -- '' RETURN\n",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { local x=inner; return 7; }; x=outer; f; printf \"A:%s:%s\" \"$?\" \"$x\"",
    "stdout": "A:7:outer",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { set -T; g; }; g() { printf body; }; f",
    "stdout": "body",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { set +T; g; }; g() { printf body; }; f",
    "stdout": "body",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; (f); printf after",
    "stdout": "bodyafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; x=$(f); printf \"<%s>\" \"$x\"",
    "stdout": "<body>",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f | while read -n 1 x; do printf \"%s\" \"$x\"; done; printf after",
    "stdout": "bodyafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { false; }; if f; then :; fi; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { local -; set +T; false; }; f; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; trap -p RETURN; trap RETURN; f() { :; }; f; printf after",
    "stdout": "trap -- 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN\nafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f; printf after",
    "stdout": "bodyR:0:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1:;A:1",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:0:;A:7",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { exit 7; }; f; printf after",
    "stdout": "",
    "stderr": "",
    "status": 7,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f; f; trap -p RETURN",
    "stdout": "bodyR:0:;bodyR:0:;trap -- 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN\n",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { g; }; g() { printf body; }; f",
    "stdout": "bodyR:0:;R:0:;",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "sourcedR:0:;A:3",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { source /dev/stdin; }; f; printf after",
    "stdout": "sourcedR:0:;R:3:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap 'printf I' RETURN; printf body; }; f; trap -p RETURN; printf after",
    "stdout": "bodyItrap -- 'printf I' RETURN\nafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap - RETURN; printf body; }; f; trap -p RETURN",
    "stdout": "body",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { trap \"\" RETURN; printf body; }; f; trap -p RETURN",
    "stdout": "bodytrap -- '' RETURN\n",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { local x=inner; return 7; }; x=outer; f; printf \"A:%s:%s\" \"$?\" \"$x\"",
    "stdout": "R:0:inner;A:7:outer",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { set -T; g; }; g() { printf body; }; f",
    "stdout": "bodyR:0:;R:0:;",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { set +T; g; }; g() { printf body; }; f",
    "stdout": "bodyR:0:;",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; (f); printf after",
    "stdout": "bodyR:0:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; x=$(f); printf \"<%s>\" \"$x\"",
    "stdout": "<bodyR:0:;>",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { printf body; }; f | while read -n 1 x; do printf \"%s\" \"$x\"; done; printf after",
    "stdout": "bodyR:0:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { false; }; if f; then :; fi; printf after",
    "stdout": "R:1:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; f() { local -; set +T; false; }; f; printf after",
    "stdout": "R:1:;after",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; trap 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN; trap -p RETURN; trap RETURN; f() { :; }; f; printf after",
    "stdout": "trap -- 'printf \"R:%s:%s;\" \"$?\" \"$x\"' RETURN\nafter",
    "stderr": "",
    "status": 0,
    "stdin": "printf sourced; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:7",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:1",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:3",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'false' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:7",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'false' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:1",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'false' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "A:3",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 0; fi' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:0",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 0; fi' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:0",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 0; fi' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "A:3",
    "stderr": "return: can only `return' from a function or sourced script\n",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 8; fi' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:8",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 8; fi' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "A:8",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'if ((n++ < 2)); then return 8; fi' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "A:3",
    "stderr": "return: can only `return' from a function or sourced script\n",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'exit 8' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "",
    "stderr": "",
    "status": 8,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'exit 8' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "",
    "stderr": "",
    "status": 8,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'exit 8' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "",
    "stderr": "",
    "status": 8,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; false' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:7",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; false' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:1",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; false' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;A:3",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; g' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;GA:7",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; g' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;GA:1",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'printf \"R:%s;\" \"$?\"; g' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "R:1;GA:3",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'trap - RETURN; printf R' RETURN; f() { false; return 7; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "RA:7",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'trap - RETURN; printf R' RETURN; f() { false; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "RA:1",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
  {
    "source": "set -T; g() { printf G; }; trap 'trap - RETURN; printf R' RETURN; source /dev/stdin; printf \"A:%s\" \"$?\"",
    "stdout": "RA:3",
    "stderr": "",
    "status": 0,
    "stdin": "false; return 3"
  },
{"source": "trap 'printf R' RETURN; (source /dev/stdin); printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; (source /dev/stdin); printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedRafter", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; x=$(source /dev/stdin); printf \"<%s>\" \"$x\"", "stdin": "printf sourced; return 3", "stdout": "<sourced>", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; x=$(source /dev/stdin); printf \"<%s>\" \"$x\"", "stdin": "printf sourced; return 3", "stdout": "<sourcedR>", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; source /dev/stdin | while read -n 1 x; do printf \"%s\" \"$x\"; done; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; source /dev/stdin | while read -n 1 x; do printf \"%s\" \"$x\"; done; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedRafter", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; set -e; f() { false; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "", "stderr": "", "status": 1},
{"source": "set -T; trap 'printf R' RETURN; set -e; f() { false; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "", "stderr": "", "status": 1},
{"source": "trap 'printf R' RETURN; set -e; f() { return 3; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "", "stderr": "", "status": 3},
{"source": "set -T; trap 'printf R' RETURN; set -e; f() { return 3; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "R", "stderr": "", "status": 3},
{"source": "trap 'printf R' RETURN; trap 'printf E' ERR; f() { false; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; trap 'printf E' ERR; f() { false; }; f; printf after", "stdin": "printf sourced; return 3", "stdout": "REafter", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; trap 'printf E' ERR; source /dev/stdin; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedREafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; trap 'printf E' ERR; source /dev/stdin; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedREafter", "stderr": "", "status": 0},
{"source": "trap 'printf R' RETURN; source /missing; printf after", "stdin": "printf sourced; return 3", "stdout": "Rafter", "stderr": "source: /missing: ENOENT: no such file or directory, lookup '/missing'\n", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; source /missing; printf after", "stdin": "printf sourced; return 3", "stdout": "Rafter", "stderr": "source: /missing: ENOENT: no such file or directory, lookup '/missing'\n", "status": 0},
{"source": "trap 'printf R' RETURN; source /dev/stdin; source /dev/stdin; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedRRafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf R' RETURN; source /dev/stdin; source /dev/stdin; printf after", "stdin": "printf sourced; return 3", "stdout": "sourcedRRafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /missing; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:1;A:1", "stderr": "source: /missing: ENOENT: no such file or directory, lookup '/missing'\n", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:1;A:0", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; return $(printf 7); }; f; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:0;A:7", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; return; }; f; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:1;A:1", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; return bad; }; f; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:1;A:2", "stderr": "return: bad: numeric argument required\n", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { false; return 3 4; }; f; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "", "stderr": "return: too many arguments\n", "status": 1},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; f() { return 1; }; ! f; printf after", "stdin": "", "stdout": "R:0;after", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "", "stdout": "R:1;A:0", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "# comment\n", "stdout": "R:1;A:0", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "printf \"S:%s;\" \"$?\"", "stdout": "S:1;R:0;A:0", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "\nprintf \"S:%s;\" \"$?\"\n", "stdout": "S:1;R:0;A:0", "stderr": "", "status": 0},
  {"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "\nfalse\n", "stdout": "R:1;A:1", "stderr": "", "status": 0},
  {"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "\nprintf \"B:%s;\" \"$?\"\n", "stdout": "B:1;R:0;A:0", "stderr": "", "status": 0},
  {"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "\n# comment\n", "stdout": "R:1;A:0", "stderr": "", "status": 0},
  {"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "false\n", "stdout": "R:1;A:1", "stderr": "", "status": 0},
  {"source": "set -T; trap 'printf \"R:%s;\" \"$?\"' RETURN; false; source /dev/stdin; printf \"A:%s\" \"$?\"", "stdin": "\ntrue\n", "stdout": "R:0;A:0", "stderr": "", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`RETURN trap ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: fixture.stdin });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('RETURN checkpoints bind the handler to its returning function', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'handler', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "set -T; trap handler RETURN; f() { return 7; }; f";
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'trap-enter') { reached = true; break; }
    assert.equal(reached, true); assert.equal(calls, 0);
    const checkpoint = execution.snapshot();
    for (const mutation of ['owner', 'handled', 'status', 'prior', 'signal', 'option']) {
      const snapshot = JSON.parse(checkpoint), trap = snapshot.frames.at(-1), owner = snapshot.frames.at(-2);
      if (mutation === 'owner') owner.phase = 'body';
      if (mutation === 'handled') owner.returning.handled = false;
      if (mutation === 'status') trap.status = 3;
      if (mutation === 'prior') owner.returning.prior = '7';
      if (mutation === 'signal') trap.signal = 'ERR';
      if (mutation === 'option') snapshot.functrace = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /snapshot/i, mutation);
      assert.equal(calls, 0);
    }
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await resumed.run();
    assert.equal(resumed.result.exitCode, 7); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});
