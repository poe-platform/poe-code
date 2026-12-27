import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "trap 'printf D' DEBUG; printf body; printf after",
    "stdin": "printf sourced",
    "stdout": "DbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; x=$(printf sub); printf \"%s\" \"$x\"",
    "stdin": "printf sourced",
    "stdout": "DDsub",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done",
    "stdin": "printf sourced",
    "stdout": "DDaDDb",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done",
    "stdin": "printf sourced",
    "stdout": "DDD0DDD1DD",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; if false; then :; else printf body; fi",
    "stdin": "printf sourced",
    "stdout": "DDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; while false; do :; done",
    "stdin": "printf sourced",
    "stdout": "D",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; case x in x) printf body;; esac",
    "stdin": "printf sourced",
    "stdout": "DDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; [[ a = b ]]; printf after",
    "stdin": "printf sourced",
    "stdout": "DDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; ((0)); printf after",
    "stdin": "printf sourced",
    "stdout": "DDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; f() { printf body; }; f",
    "stdin": "printf sourced",
    "stdout": "Dbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; f() { printf body; }; declare -ft f; f",
    "stdin": "printf sourced",
    "stdout": "DDDDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; f() { printf body; }; declare -ft f; declare +t f; f",
    "stdin": "printf sourced",
    "stdout": "DDDDDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; source /dev/stdin; printf after",
    "stdin": "printf sourced",
    "stdout": "DsourcedDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; eval \"printf body\"; printf after",
    "stdin": "printf sourced",
    "stdout": "DDbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; printf a | while read -n 1 x; do printf \"%s\" \"$x\"; done",
    "stdin": "printf sourced",
    "stdout": "Da",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; (printf body); printf after",
    "stdin": "printf sourced",
    "stdout": "bodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; { printf body; }; printf after",
    "stdin": "printf sourced",
    "stdout": "DbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; trap -p DEBUG; trap DEBUG; printf after",
    "stdin": "printf sourced",
    "stdout": "Dtrap -- 'printf D' DEBUG\nDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; printf body; printf after",
    "stdin": "printf sourced",
    "stdout": "DbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; x=$(printf sub); printf \"%s\" \"$x\"",
    "stdin": "printf sourced",
    "stdout": "DDDsub",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done",
    "stdin": "printf sourced",
    "stdout": "DDaDDb",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done",
    "stdin": "printf sourced",
    "stdout": "DDD0DDD1DD",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; if false; then :; else printf body; fi",
    "stdin": "printf sourced",
    "stdout": "DDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; while false; do :; done",
    "stdin": "printf sourced",
    "stdout": "D",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; case x in x) printf body;; esac",
    "stdin": "printf sourced",
    "stdout": "DDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; [[ a = b ]]; printf after",
    "stdin": "printf sourced",
    "stdout": "DDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; ((0)); printf after",
    "stdin": "printf sourced",
    "stdout": "DDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; f() { printf body; }; f",
    "stdin": "printf sourced",
    "stdout": "DDDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; f() { printf body; }; declare -ft f; f",
    "stdin": "printf sourced",
    "stdout": "DDDDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; f() { printf body; }; declare -ft f; declare +t f; f",
    "stdin": "printf sourced",
    "stdout": "DDDDDbody",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; source /dev/stdin; printf after",
    "stdin": "printf sourced",
    "stdout": "DDsourcedDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; eval \"printf body\"; printf after",
    "stdin": "printf sourced",
    "stdout": "DDbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; printf a | while read -n 1 x; do printf \"%s\" \"$x\"; done",
    "stdin": "printf sourced",
    "stdout": "DDDaD",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; (printf body); printf after",
    "stdin": "printf sourced",
    "stdout": "DbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; { printf body; }; printf after",
    "stdin": "printf sourced",
    "stdout": "DbodyDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; trap -p DEBUG; trap DEBUG; printf after",
    "stdin": "printf sourced",
    "stdout": "Dtrap -- 'printf D' DEBUG\nDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D; false' DEBUG; printf body; printf \"<%s>\" \"$?\"",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DbodyD<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"<%s>\" \"$?\"' DEBUG; false; :; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "<0><1><0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'trap - DEBUG; printf D' DEBUG; printf body; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "Dbodyafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D; trap \"printf E\" DEBUG' DEBUG; printf body; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DbodyEafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; f() { local x=hi; return 7; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDDDD<7>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; source /dev/stdin; trap -p DEBUG; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DSsourcedStrap -- 'printf S' DEBUG\nSafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; source /dev/stdin; trap -p DEBUG; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDSsourcedStrap -- 'printf S' DEBUG\nSafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; printf '%s' \"$(printf inner)\"; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DinnerDafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D >&2' DEBUG; printf a | printf b; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "bafter",
    "stderr": "DDD",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; for x in; do :; done; printf after",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "Dafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; for x in $(printf a); do :; done",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DD",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; for x in $(printf a); do :; done",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DD",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; f() { :; }; trap 'printf E' ERR; false",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDDE",
    "stderr": "",
    "status": 1
  },
  {
    "source": "trap 'printf D' DEBUG; trap 'printf E' EXIT; :",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDDE",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; trap 'printf R' RETURN; f() { :; }; f",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDDDDR",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; f() { trap 'printf F' DEBUG; :; }; f; :",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DFF",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'printf D' DEBUG; f() { trap 'printf F' DEBUG; :; }; f; :",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DDDFF",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf D' DEBUG; g() { printf G; }; f() { trap 'g' DEBUG; :; }; f; :",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "DGG",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -T; trap 'g' DEBUG; g() { printf G; }; :",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "G",
    "stderr": "",
    "status": 0
  },
  {
    "source": "n=0; trap '((n++)); if ((n<4)); then return 3; fi' DEBUG; f() { printf F; }; f; printf \"A:%s:%s\" \"$?\" \"$n\"",
    "stdin": "trap \"printf S\" DEBUG; printf sourced",
    "stdout": "FA:0:2",
    "stderr": "return: can only `return' from a function or sourced script\nreturn: can only `return' from a function or sourced script\n",
    "status": 0
  },
{"source": "trap 'printf D' DEBUG; printf a | printf b; printf after", "stdin": "1\n", "stdout": "DDbDafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; printf a | printf b; printf after", "stdin": "1\n", "stdout": "DDbDafter", "stderr": "", "status": 0},
{"source": "shopt -s lastpipe; trap 'printf D' DEBUG; printf a | read -n 1 x; printf \"<%s>\" \"$x\"", "stdin": "1\n", "stdout": "DDD<a>", "stderr": "", "status": 0},
{"source": "shopt -s lastpipe; set -T; trap 'printf D' DEBUG; printf a | read -n 1 x; printf \"<%s>\" \"$x\"", "stdin": "1\n", "stdout": "DDD<a>", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; : & wait; printf after", "stdin": "1\n", "stdout": "DDDafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; : & wait; printf after", "stdin": "1\n", "stdout": "DDDafter", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; { :; } & wait; printf after", "stdin": "1\n", "stdout": "DDafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; { :; } & wait; printf after", "stdin": "1\n", "stdout": "DDDafter", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; printf a > /discard; printf after", "stdin": "1\n", "stdout": "DDafter", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; select x in a; do printf \"<%s>\" \"$x\"; break; done", "stdin": "1\n", "stdout": "DD<a>D", "stderr": "1) a\n#? ", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; f() { printf \"<%s>\" \"$1\"; }; f hello", "stdin": "1\n", "stdout": "DDD<hello>", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; f() { local -; set +T; g; }; g() { printf G; }; f; g", "stdin": "1\n", "stdout": "DDDDDGDDDG", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; trap -p; trap SIGDEBUG; printf after", "stdin": "1\n", "stdout": "Dtrap -- 'printf D' DEBUG\nDDafter", "stderr": "trap: expected an action and signal operands\n", "status": 0},
{"source": "trap 'printf D' DEBUG; trap '' DEBUG; printf after", "stdin": "1\n", "stdout": "Dafter", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; ! :; : && : || :", "stdin": "1\n", "stdout": "DDD", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; { printf body; } > /discard; printf after", "stdin": "1\n", "stdout": "Dafter", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; (printf body) > /discard; printf after", "stdin": "1\n", "stdout": "Dafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++))' DEBUG; : | :; printf \"%s\" \"$n\"", "stdin": "1\n", "stdout": "3", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++))' DEBUG; : & wait; printf \"%s\" \"$n\"", "stdin": "1\n", "stdout": "3", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++))' DEBUG; : | : | :; printf \"%s\" \"$n\"", "stdin": "1\n", "stdout": "4", "stderr": "", "status": 0},
{"source": "x=old; trap 'printf \"D:%s;\" \"$x\"' DEBUG; for x in a b; do :; done", "stdin": "1\n", "stdout": "D:old;D:a;D:a;D:b;", "stderr": "", "status": 0},
{"source": "x=old; trap 'printf \"D:%s;\" \"$x\"' DEBUG; select x in a; do break; done", "stdin": "1\n", "stdout": "D:old;D:a;", "stderr": "1) a\n#? ", "status": 0},
{"source": "n=0; trap '((n++))' DEBUG; printf \"%s\" \"$n\"", "stdin": "1\n", "stdout": "1", "stderr": "", "status": 0},
{"source": "set -T; n=0; trap '((n++)); if ((n==3)); then return 7; fi' DEBUG; f() { printf F; printf G; }; f; printf \"A:%s:%s\" \"$?\" \"$n\"", "stdin": "1\n", "stdout": "A:7:4", "stderr": "", "status": 0},
{"source": "set -T; trap 'return 7' DEBUG; f() { printf F; }; f; printf after", "stdin": "1\n", "stdout": "after", "stderr": "return: can only `return' from a function or sourced script\nreturn: can only `return' from a function or sourced script\n", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after", "stdin": "1\n", "stdout": "aafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then continue; fi' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after", "stdin": "1\n", "stdout": "abafter", "stderr": "", "status": 0},
{"source": "trap 'exit 7' DEBUG; printf forbidden", "stdin": "1\n", "stdout": "", "stderr": "", "status": 7},
{"source": "set -e; trap 'false' DEBUG; printf after", "stdin": "1\n", "stdout": "", "stderr": "", "status": 1},
{"source": "trap 'printf D' DEBUG; ! false; printf \"<%s>\" \"$?\"", "stdin": "1\n", "stdout": "DD<0>", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; trap 'printf E' ERR; false", "stdin": "1\n", "stdout": "DDDE", "stderr": "", "status": 1},
{"source": "trap 'printf D' DEBUG; f() { trap - DEBUG; :; }; f; :", "stdin": "1\n", "stdout": "DD", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; f() { trap - DEBUG; :; }; f; :", "stdin": "1\n", "stdout": "DDD", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; f() { eval \"printf E\"; }; f; :", "stdin": "1\n", "stdout": "DED", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; f() { eval \"printf E\"; }; f; :", "stdin": "1\n", "stdout": "DDDDED", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; printf a | { read -n 1 x; printf \"%s\" \"$x\"; }; :", "stdin": "1\n", "stdout": "DaD", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; printf a | { read -n 1 x; printf \"%s\" \"$x\"; }; :", "stdin": "1\n", "stdout": "DDDaD", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; coproc { printf body; }; wait", "stdin": "1\n", "stdout": "D", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; printf D; fi; printf E' DEBUG; for x in a b; do printf \"%s\" \"$x\"; printf B; done; printf after", "stdin": "1\n1\n", "stdout": "EaEafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then continue; printf D; fi; printf E' DEBUG; for x in a b; do printf \"%s\" \"$x\"; printf B; done; printf after", "stdin": "1\n1\n", "stdout": "EaEEbEBEafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==1)); then break; fi' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after", "stdin": "1\n1\n", "stdout": "after", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==1)); then continue; fi' DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after", "stdin": "1\n1\n", "stdout": "bafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for x in a b; do : | printf \"%s\" \"$x\"; done; printf after", "stdin": "1\n1\n", "stdout": "after", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for x in a b; do ((1)); printf forbidden; done; printf after", "stdin": "1\n1\n", "stdout": "after", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for x in a b; do [[ a = a ]]; printf forbidden; done; printf after", "stdin": "1\n1\n", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; select x in a; do :; done", "stdin": "1\n1\n", "stdout": "DDD\n", "stderr": "1) a\n#? #? #? ", "status": 1},
{"source": "trap 'printf D' DEBUG; select x in; do :; done", "stdin": "1\n1\n", "stdout": "D", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; false && : & wait; printf after", "stdin": "1\n1\n", "stdout": "DDafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"<%s>\" \"$(printf H)\"' DEBUG; printf B", "stdin": "return 3\n", "stdout": "<H>B", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf \"<%s>\" \"$(printf H)\"' DEBUG; f() { :; }; f", "stdin": "return 3\n", "stdout": "<H><H><H>", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; x=$(printf B); printf \"%s\" \"$x\"", "stdin": "return 3\n", "stdout": "DDDB", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; x=$(printf B); printf \"%s\" \"$x\"", "stdin": "return 3\n", "stdout": "DDB", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then continue; fi' DEBUG; for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done; printf after", "stdin": "return 3\n", "stdout": "1after", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==1)); then break; fi' DEBUG; for ((i=0;i<2;i++)); do printf \"%s\" \"$i\"; done; printf after", "stdin": "return 3\n", "stdout": "after", "stderr": "", "status": 0},
{"source": "trap 'printf D' DEBUG; source /dev/stdin; printf after", "stdin": "return 3\n", "stdout": "DDafter", "stderr": "", "status": 0},
{"source": "set -T; trap 'printf D' DEBUG; source /dev/stdin; printf after", "stdin": "return 3\n", "stdout": "DDDafter", "stderr": "", "status": 0},
{"source": "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for a in x; do for b in y; do :; done; done; printf after", "stdin": "return 3\n", "stdout": "after", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`DEBUG ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: 'stdin' in fixture ? fixture.stdin : 'value\n' });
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

test('DEBUG effects run once through checkpoints before and after the observed command', async () => {
  const fs = createMemoryFuseFileSystem();
  let handlers = 0, bodies = 0;
  const commands = new CommandRegistry([
    { name: 'handler', execute: () => { handlers++; return { exitCode: 0 }; } },
    { name: 'body', execute: () => { bodies++; return { exitCode: 0 }; } },
  ]);
  const source = "trap handler DEBUG; body; body";
  try {
    let execution = new DurableExecution(source, { fs, commands });
    const signals: string[] = [];
    while (execution.executionState !== 'finished') {
      const boundary = await execution.step();
      if (boundary.kind === 'trap-enter' || boundary.kind === 'trap-leave') signals.push(boundary.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.deepEqual(signals, ['trap-enter', 'trap-leave', 'trap-enter', 'trap-leave']);
    assert.equal(handlers, 2); assert.equal(bodies, 2);
  } finally { await fs.destroy(); }
});

test('DEBUG snapshots validate observed commands, hidden handlers and deferred loop transfers', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "n=0; trap '((n++)); if ((n==2)); then break; fi' DEBUG; for x in a b; do :; done; f() { :; }; f";
  const checked = new Set<string>();
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      const reject = (name: string, mutate: (state: typeof saved) => void): void => {
        if (checked.has(name)) return;
        const state = JSON.parse(snapshot); mutate(state);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, name);
        checked.add(name);
      };
      const trap = saved.frames.findIndex((frame: { kind: string; signal?: string }) => frame.kind === 'trap' && frame.signal === 'DEBUG');
      if (trap > 0) {
        reject('missing observation', state => { delete state.frames[trap - 1].debugged; });
        reject('invalid observation', state => { state.frames[trap - 1].debugged = 'yes'; });
        reject('invalid phase', state => { state.frames[trap - 1].phase = 'finish'; });
      }
      const transfer = saved.frames.findIndex((frame: { debugFlow?: unknown }) => frame.debugFlow);
      if (transfer >= 0) {
        reject('transfer destination', state => { state.frames[transfer].debugFlow.target = transfer; });
        reject('transfer operation', state => { state.frames[transfer].debugFlow.action = 'exit'; });
        reject('transfer source', state => { state.frames[transfer].debugFlow.script = 100000; });
      }
      const call = saved.frames.findIndex((frame: { debugTrap?: unknown }) => frame.debugTrap);
      if (call >= 0) reject('hidden handler', state => { state.frames[call].debugTrap.source = 123; });
      DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(checked.size, 7);
  } finally { await fs.destroy(); }
});
