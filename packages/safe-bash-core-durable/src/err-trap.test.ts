import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; false; printf \"A:%s\" \"$?\"",
    "stdout": "E:1;A:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; false",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; true; false; true",
    "stdout": "E:1;",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; ! false; false || :; false && :; :",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; if false; then :; fi; while false; do :; done; until true; do :; done",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; if true; then false; fi",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; { false; }; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; (false); printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; x=$(false); printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; printf \"%s\" \"$(false)\"; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; false | true; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; true | false; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; set -o pipefail; false | true; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; printf after; }; f",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; }; f",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; }; f || :",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; eval false; printf after",
    "stdout": "E:1;E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; source /dev/stdin; printf after",
    "stdout": "E:1;sourcedafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; set -e; false; printf after",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; for 1 in a; do :; done; printf after",
    "stdout": "after",
    "stderr": "`1': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; ((0)); printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; [[ a = b ]]; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; return 3; printf after",
    "stdout": "E:2;after",
    "stderr": "return: can only `return' from a function or sourced script\n",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { return 3; }; f; printf after",
    "stdout": "E:3;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { local -; set +E; false; }; f; false",
    "stdout": "E:1;E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; trap -p ERR; trap - ERR; false; printf after",
    "stdout": "trap -- 'printf \"E:%s;\" \"$?\"' ERR\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; trap \"\" ERR; false; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; false' ERR; false; printf \"A:%s\" \"$?\"",
    "stdout": "H:1;A:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; exit 7' ERR; false; printf after",
    "stdout": "H:1;",
    "stderr": "",
    "status": 7
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; return 7' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "innerA:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { trap 'printf inner' ERR; false; }; f; false",
    "stdout": "innerinnerinner",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf \"E:%s;\" \"$?\"' ERR; f() { trap - ERR; false; }; f; false",
    "stdout": "E:1;E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; false; printf \"A:%s\" \"$?\"",
    "stdout": "E:1;A:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; false",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; true; false; true",
    "stdout": "E:1;",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; ! false; false || :; false && :; :",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; if false; then :; fi; while false; do :; done; until true; do :; done",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; if true; then false; fi",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; { false; }; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; (false); printf after",
    "stdout": "E:1;E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; x=$(false); printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; printf \"%s\" \"$(false)\"; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; false | true; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; true | false; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; set -o pipefail; false | true; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; printf after; }; f",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; }; f",
    "stdout": "E:1;E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { false; }; f || :",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; eval false; printf after",
    "stdout": "E:1;E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; source /dev/stdin; printf after",
    "stdout": "E:1;sourcedafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; set -e; false; printf after",
    "stdout": "E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; for 1 in a; do :; done; printf after",
    "stdout": "after",
    "stderr": "`1': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; ((0)); printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; [[ a = b ]]; printf after",
    "stdout": "E:1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; return 3; printf after",
    "stdout": "E:2;after",
    "stderr": "return: can only `return' from a function or sourced script\n",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { return 3; }; f; printf after",
    "stdout": "E:3;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { local -; set +E; false; }; f; false",
    "stdout": "E:1;E:1;E:1;",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; trap -p ERR; trap - ERR; false; printf after",
    "stdout": "trap -- 'printf \"E:%s;\" \"$?\"' ERR\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; trap \"\" ERR; false; printf after",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; false' ERR; false; printf \"A:%s\" \"$?\"",
    "stdout": "H:1;A:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; exit 7' ERR; false; printf after",
    "stdout": "H:1;",
    "stderr": "",
    "status": 7
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; trap 'printf \"H:%s;\" \"$?\"; return 7' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"",
    "stdout": "H:1;H:7;A:7",
    "stderr": "return: can only `return' from a function or sourced script\n",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { trap 'printf inner' ERR; false; }; f; false",
    "stdout": "innerinnerinner",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -E; trap 'printf \"E:%s;\" \"$?\"' ERR; f() { trap - ERR; false; }; f; false",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "set -e; trap 'printf E; set +e' ERR; false; printf after",
    "stdout": "Eafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; trap 'printf E; true' ERR; false; printf after",
    "stdout": "E",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf E; set -e' ERR; false; printf after",
    "stdout": "E",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf E' ERR; f() { trap -p ERR; }; f; trap -p ERR",
    "stdout": "trap -- 'printf E' ERR\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf E' ERR; f() { set +E; g; }; g() { false; }; f; false",
    "stdout": "EEE",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf E' ERR; f() { set -E; false; }; f; false",
    "stdout": "EE",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf E' ERR; f() { trap \"\" ERR; }; f; false; trap -p ERR",
    "stdout": "trap -- '' ERR\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf E' ERR; f() { trap 'printf I' ERR; trap - ERR; }; f; false",
    "stdout": "E",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf E' ERR; false > /missing/file; printf after",
    "stdout": "Eafter",
    "stderr": "/missing/file: No such file or directory\n",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; false | false; printf after",
    "stdout": "E:1:1 1;after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -E; trap 'printf E' ERR; { false; printf A; } | { false; printf B; }; printf after",
    "stdout": "EBafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf E' ERR; trap -p; trap ERR; false; printf after",
    "stdout": "trap -- 'printf E' ERR\nafter",
    "stderr": "",
    "status": 0
  },
{"source": "trap 'printf E' ERR; trap -p; false; printf after", "stdout": "trap -- 'printf E' ERR\nEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' err; trap -p; false; printf after", "stdout": "trap -- 'printf E' ERR\nEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' SIGERR; trap -p; false; printf after", "stdout": "after", "stderr": "trap: SIGERR: invalid signal specification\n", "status": 0},
{"source": "trap 'printf E' 66; trap -p; false; printf after", "stdout": "after", "stderr": "trap: 66: invalid signal specification\n", "status": 0},
{"source": "trap 'printf E' 066; trap -p; false; printf after", "stdout": "after", "stderr": "trap: 066: invalid signal specification\n", "status": 0},
{"source": "trap 'printf E' 65; trap -p; false; printf after", "stdout": "after", "stderr": "trap: 65: invalid signal specification\n", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; set -e; f() { false; printf inner; }; f; printf after", "stdout": "", "stderr": "", "status": 1},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; set -e; f() { false; printf inner; }; f; printf after", "stdout": "E", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; }; set -e; f() { false; }; f || :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; set -e; f() { false; }; f || :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; f() { trap 'printf I' ERR; (false); }; f; false", "stdout": "III", "stderr": "", "status": 1},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; f() { trap 'printf I' ERR; (false); }; f; false", "stdout": "IIII", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; }; (trap -p ERR; false); printf after", "stdout": "trap -- 'printf E' ERR\nEafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; (trap -p ERR; false); printf after", "stdout": "trap -- 'printf E' ERR\nEEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; x=$(trap -p ERR; false); printf \"<%s>\" \"$x\"", "stdout": "E<trap -- 'printf E' ERR>", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; x=$(trap -p ERR; false); printf \"<%s>\" \"$x\"", "stdout": "E<trap -- 'printf E' ERR\nE>", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; false & wait; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; false & wait; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; false & wait \"$!\"; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; false & wait \"$!\"; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; { false; } | :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; { false; } | :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; : | { false; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; : | { false; }; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; f() { false; }; : | f; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; f() { false; }; : | f; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; f() { false; }; f | :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; f() { false; }; f | :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; shopt -s lastpipe; : | false; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; shopt -s lastpipe; : | false; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; shopt -s lastpipe; : | { false; }; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; shopt -s lastpipe; : | { false; }; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; trap 'printf \"E:%s;\" \"$?\"; false; printf H' ERR; false; printf after", "stdout": "E:1;Hafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; trap 'printf \"E:%s;\" \"$?\"; false; printf H' ERR; false; printf after", "stdout": "E:1;Hafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; set -e; trap 'printf E; false; printf H' ERR; false; printf after", "stdout": "E", "stderr": "", "status": 1},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; set -e; trap 'printf E; false; printf H' ERR; false; printf after", "stdout": "E", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; }; trap 'printf E; if ((BASH_SUBSHELL < 2)); then (false); fi; printf H' ERR; false; printf after", "stdout": "EHafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; trap 'printf E; if ((BASH_SUBSHELL < 2)); then (false); fi; printf H' ERR; false; printf after", "stdout": "EEEHHHafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; trap 'trap - ERR; printf E' ERR; false; false", "stdout": "E", "stderr": "", "status": 1},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; trap 'trap - ERR; printf E' ERR; false; false", "stdout": "E", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; }; trap 'printf \"E:%s;\" \"$?\"' ERR; false; printf \":%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "stdout": "E:1;:1:1", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; trap 'printf \"E:%s;\" \"$?\"' ERR; false; printf \":%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "stdout": "E:1;:1:1", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; false && true || false; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; false && true || false; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! { false; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! { false; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; if f; then :; fi; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; if f; then :; fi; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; set +E; f() { false; }; f; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; set +E; f() { false; }; f; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; f() { set -E; g; }; g() { false; }; f; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; f() { set -E; g; }; g() { false; }; f; printf after", "stdout": "EEEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! { false; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! { false; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! (false); printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! (false); printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! f; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! f; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! if true; then false; fi; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! if true; then false; fi; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! for x in a; do false; done; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! for x in a; do false; done; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! while true; do false; break; done; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! while true; do false; break; done; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; if ! { false; }; then :; fi; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; if ! { false; }; then :; fi; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! eval false; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! eval false; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; { false; } || :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; { false; } || :; printf after", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! { f; }; printf after", "stdout": "Eafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! { f; }; printf after", "stdout": "EEafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; }; ! { set -e; false; printf inner; }; printf after", "stdout": "E", "stderr": "", "status": 1},
{"source": "set -E; trap 'printf E' ERR; f() { false; }; ! { set -e; false; printf inner; }; printf after", "stdout": "E", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; set -e; ! { false; printf inner; }; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; set -e; ! { false; printf inner; }; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; set -e; ! f; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; set -e; ! f; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; ! { false; printf inner; }; printf after", "stdout": "Einnerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; ! { false; printf inner; }; printf after", "stdout": "Einnerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; set -e; ! { set +e; set -e; false; printf inner; }; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; set -e; ! { set +e; set -e; false; printf inner; }; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; ! f; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; ! f; printf after", "stdout": "", "stderr": "", "status": 1},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; if f; then :; fi; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; if f; then :; fi; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { false; printf inner; }; f || :; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "trap 'printf E' ERR; f() { set -e; false; printf inner; }; f || :; printf after", "stdout": "innerafter", "stderr": "", "status": 0},
{"source": "set -E; trap 'return 0' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "A:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'return 0' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "B:1B:2A:0", "stderr": "return: can only `return' from a function or sourced script\nreturn: can only `return' from a function or sourced script\n", "status": 0},
{"source": "set -E; trap 'return 7' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "A:7", "stderr": "return: can only `return' from a function or sourced script\n", "status": 0},
{"source": "set -E; trap 'return 7' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "B:1B:2A:0", "stderr": "return: can only `return' from a function or sourced script\nreturn: can only `return' from a function or sourced script\n", "status": 0},
{"source": "set -E; trap 'exit 0' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "", "stderr": "", "status": 0},
{"source": "set -E; trap 'exit 0' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "", "stderr": "", "status": 0},
{"source": "set -E; trap 'exit 9' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "", "stderr": "", "status": 9},
{"source": "set -E; trap 'exit 9' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "", "stderr": "", "status": 9},
{"source": "set -E; trap 'break' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "innerA:0", "stderr": "break: only meaningful in a `for', `while', or `until' loop\n", "status": 0},
{"source": "set -E; trap 'break' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "A:1", "stderr": "", "status": 0},
{"source": "set -E; trap 'continue' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "innerA:0", "stderr": "continue: only meaningful in a `for', `while', or `until' loop\n", "status": 0},
{"source": "set -E; trap 'continue' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "A:1", "stderr": "", "status": 0},
{"source": "set -E; trap 'set +e; false' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "innerA:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'set +e; false' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "B:1B:2A:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'trap - ERR; false' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "innerA:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'trap - ERR; false' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "B:1B:2A:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E; false' ERR; f() { false; printf inner; }; f; printf \"A:%s\" \"$?\"", "stdout": "EinnerA:0", "stderr": "", "status": 0},
{"source": "set -E; trap 'printf E; false' ERR; for i in 1 2; do false; printf \"B:%s\" \"$i\"; done; printf \"A:%s\" \"$?\"", "stdout": "EB:1EB:2A:0", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`ERR trap ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: 'false; printf sourced' });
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

test('ERR checkpoints reject a changed failure owner before invoking the handler', async () => {
  const fs = createMemoryFuseFileSystem();
  let failures = 0, handlers = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 9 }; } },
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
  ]);
  const source = "trap handler ERR; fail; :";
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'trap-enter') { reached = true; break; }
    assert.equal(reached, true); assert.equal(failures, 1); assert.equal(handlers, 0);
    const checkpoint = execution.snapshot();
    for (const mutation of ['owner', 'command', 'status', 'statuses', 'signal', 'source', 'option']) {
      const snapshot = JSON.parse(checkpoint), trap = snapshot.frames.at(-1);
      if (mutation === 'owner') trap.failure.list = 0;
      if (mutation === 'command') trap.failure.command = 99;
      if (mutation === 'status') trap.status = 0;
      if (mutation === 'statuses') trap.failure.statuses = [258];
      if (mutation === 'signal') trap.signal = 'TERM';
      if (mutation === 'source') trap.failure.script = 99;
      if (mutation === 'option') snapshot.errtrace = 'yes';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /snapshot/i, mutation);
      assert.equal(handlers, 0);
    }
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await resumed.run();
    assert.equal(resumed.executionState, 'finished'); assert.equal(resumed.result.exitCode, 0);
    assert.equal(failures, 1); assert.equal(handlers, 1);
  } finally { await fs.destroy(); }
});

test('ERR entry and completion events retain their own dynamic source after restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  const definition = "trap 'printf handled' ERR", source = `eval "${definition}"; false`;
  let execution = new DurableExecution(source, { fs, commands });
  const events: { kind: string; source: unknown; offset: number }[] = [];
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' || event.kind === 'after-command' && event.offset === source.indexOf('false')) events.push({ kind: event.kind, source: event.source, offset: event.offset });
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'handled');
    assert.deepEqual(events, [{ kind: 'trap-enter', source: definition, offset: 0 }, { kind: 'after-command', source, offset: source.indexOf('false') }]);
  } finally { await fs.destroy(); }
});
