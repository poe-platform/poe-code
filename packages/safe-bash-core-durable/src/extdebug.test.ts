import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
import type { Snapshot } from './machine.js';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Filesystem diagnostics use the supplied SafeFS error format.
const cases = [
  {
    "source": "f() { :; }; declare -F f; shopt -s extdebug; declare -F f; declare -F; declare -Fp f",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "f\nf 1 environment\ndeclare -f f\ndeclare -f f\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { :; }; declare -Fx f; declare -F missing",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; printf skip; printf after; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; printf skip; printf after; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; false; printf skip; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; printf skip && printf yes || printf no",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "yes",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; f() { printf before; printf skip; printf after; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "before<2>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"f\") return 1;; esac; }; trap debug DEBUG; f() { printf forbidden; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; f() { false; printf skip; printf after; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "<2>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; printf skip | while read -n 1 x; do printf \"%s\" \"$x\"; done; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; printf skip & wait; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"for x in a b\") return 1;; esac; }; trap debug DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"case a in \") return 1;; esac; }; trap debug DEBUG; case a in a) printf forbidden;; esac; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"((i=0))\") return 1;; esac; }; trap debug DEBUG; for ((i=0;i<1;i++)); do printf body; done; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "bodyafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"((i<1))\") return 1;; esac; }; trap debug DEBUG; for ((i=0;i<1;i++)); do printf body; done; printf after",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"[[ a = a ]]\") return 1;; esac; }; trap debug DEBUG; [[ a = a ]] && printf yes || printf no",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "yes",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"((1))\") return 1;; esac; }; trap debug DEBUG; ((1)) && printf yes || printf no",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "yes",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -p BASH_ARGC BASH_ARGV; set -- a b; declare -p BASH_ARGC BASH_ARGV; shopt -s extdebug; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -- a b; shopt -s extdebug; f() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\" [2]=\"b\" [3]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { declare -p BASH_ARGC BASH_ARGV; g inner; }; g() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"1\" [1]=\"2\" [2]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"inner\" [1]=\"two\" [2]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f() { shopt -s extdebug; declare -p BASH_ARGC BASH_ARGV; g inner; }; g() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"1\" [1]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"inner\" [1]=\"two\" [2]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"2\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { shopt -u extdebug; declare -p BASH_ARGC BASH_ARGV; g inner; }; g() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { shift; set -- changed; declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { local BASH_ARGC=(9); local BASH_ARGV=(override); declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "f: BASH_ARGC: variable may not be assigned value\nlocal: BASH_ARGC: variable may not be assigned value\nBASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; unset BASH_ARGC BASH_ARGV; f() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "unset: BASH_ARGC: cannot unset\nunset: BASH_ARGV: cannot unset\n",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; BASH_ARGC=(8); BASH_ARGV=(changed); f() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "",
    "stderr": "",
    "status": 1
  },
  {
    "source": "shopt -s extdebug; source /dev/stdin one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "declare -p BASH_ARGC BASH_ARGV\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -p extdebug; shopt -s extdebug; shopt -p extdebug; shopt -qo functrace; printf \"T:%s\" \"$?\"; shopt -qo errtrace; printf \"E:%s\" \"$?\"; shopt -u extdebug; shopt -p extdebug; shopt -qo functrace; printf \"T:%s\" \"$?\"; shopt -qo errtrace; printf \"E:%s\" \"$?\"",
    "stdin": "",
    "stdout": "shopt -u extdebug\nshopt -s extdebug\nT:0E:0shopt -u extdebug\nT:1E:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; set +T; shopt -p extdebug; shopt -qo errtrace; printf \"E:%s\" \"$?\"; shopt -qo functrace; printf \"T:%s\" \"$?\"; shopt -u extdebug; shopt -qo errtrace; printf \"E:%s\" \"$?\"",
    "stdin": "",
    "stdout": "shopt -s extdebug\nE:0T:1E:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -ET; shopt -u extdebug; shopt -qo errtrace; printf \"E:%s\" \"$?\"; shopt -qo functrace; printf \"T:%s\" \"$?\"",
    "stdin": "",
    "stdout": "E:1T:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; trap \"false\" DEBUG; printf forbidden",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; trap \"false\" DEBUG; ! printf forbidden; :",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\"*) return 1;; esac; }; trap debug DEBUG; printf skip >/dev/null; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; x=$(printf skip); printf \"<%s>\" \"$x\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; source /dev/stdin; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "before<2>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; f() { eval \"printf before; printf skip; printf after\"; printf forbidden; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "before<2>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; f() { (printf skip; printf after); printf parent; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "parent<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; printf input | printf skip; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; shopt -s lastpipe; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; : | printf skip; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 2;; esac; }; trap debug DEBUG; f() { : | printf skip; printf forbidden; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<0>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; n=0; debug() { case $BASH_COMMAND in f) ((n++)); if ((n==2)); then return 1; fi;; esac; return 0; }; trap debug DEBUG; f() { printf forbidden; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<1>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; n=0; debug() { case $BASH_COMMAND in f) ((n++)); if ((n==2)); then return 2; fi;; esac; return 0; }; trap debug DEBUG; f() { printf forbidden; }; f; printf \"<%s>\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "<2>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") shopt -u extdebug; return 1;; esac; }; trap debug DEBUG; printf skip; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "skipafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "debug() { case $BASH_COMMAND in \"printf skip\") shopt -s extdebug; return 1;; esac; }; trap debug DEBUG; printf skip; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; while printf skip; do printf body; break; done; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "bodyafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"printf skip\") return 1;; esac; }; trap debug DEBUG; until printf skip; do printf body; break; done; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; debug() { case $BASH_COMMAND in \"select x in a\") return 1;; esac; }; trap debug DEBUG; select x in a; do printf body; break; done; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; n=0; debug() { case $BASH_COMMAND in \"for x in a b\") ((n++)); if ((n==1)); then return 1; fi;; esac; return 0; }; trap debug DEBUG; for x in a b; do printf \"%s\" \"$x\"; done; printf after",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "bafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; n=0; debug() { case $BASH_COMMAND in \"((i++))\") ((n++)); if ((n==1)); then return 1; fi;; esac; return 0; }; trap debug DEBUG; for ((i=0;i<1;i++)); do printf \"%s\" \"$i\"; done",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "00",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; set -- a b; f() { declare -p BASH_ARGC BASH_ARGV; }; f one two; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"two\" [1]=\"one\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { declare -p BASH_ARGC BASH_ARGV; }; f; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"0\" [1]=\"0\")\ndeclare -a BASH_ARGV=()\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; trap 'declare -p BASH_ARGC BASH_ARGV' DEBUG; :",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { trap 'declare -p BASH_ARGC BASH_ARGV' RETURN; :; }; f a b; declare -p BASH_ARGC BASH_ARGV",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "declare -a BASH_ARGC=([0]=\"2\" [1]=\"0\")\ndeclare -a BASH_ARGV=([0]=\"b\" [1]=\"a\")\ndeclare -a BASH_ARGC=([0]=\"0\")\ndeclare -a BASH_ARGV=()\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { local -; shopt -u extdebug; }; f; shopt -p extdebug; shopt -qo functrace; printf \"T:%s\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "shopt -u extdebug\nT:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; (shopt -u extdebug); shopt -p extdebug; shopt -qo functrace; printf \"T:%s\" \"$?\"",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "shopt -s extdebug\nT:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; f() { :; }; f()\n{ :; }; declare -F f",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "f 1 environment\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; eval 'f() { :; }'; declare -F f",
    "stdin": "printf before; printf skip; printf after\n",
    "stdout": "f 1 environment\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; source /dev/stdin; declare -F f",
    "stdin": "\nf() { :; }\n",
    "stdout": "f 2 /dev/stdin\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; source /dev/stdin; f; declare -F f",
    "stdin": "f() { declare -F f; }\n",
    "stdout": "f 1 /dev/stdin\nf 1 /dev/stdin\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug; source /dev/stdin; f() { :; }; declare -F f",
    "stdin": "\nf() { :; }\n",
    "stdout": "f 1 environment\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug\nfunction f\n{ :; }\ndeclare -F f",
    "stdin": "",
    "stdout": "f 2 environment\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s extdebug\n\nf()\n{\n :\n}\ndeclare -F f",
    "stdin": "",
    "stdout": "f 3 environment\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ :; local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "f(){ ((1)); local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "((: BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "f(){ [[ a = a ]]; local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "[[: BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "f(){ { local BASH_ARGV=(x); }; }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "f: BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "f(){ g(){ :; }; local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "f: BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "set -T; trap \":\" DEBUG; f(){ local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  },
  {
    "source": "f(){ ( : ); local BASH_ARGV=(x); }; f",
    "stdin": "",
    "stdout": "",
    "stderr": "f: BASH_ARGV: variable may not be assigned value\nlocal: BASH_ARGV: variable may not be assigned value\n",
    "status": 1
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`extdebug ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(),
    { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: fixture.stdin, argv0: 'bash' });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('extdebug snapshot flags are validated before commands execute', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Invalid extdebug snapshot ran a command'); } }]);
  try {
    const execution = new DurableExecution('effect', { fs, commands });
    for (const flag of [undefined, 1, 'true', null, []]) {
      const state = JSON.parse(execution.snapshot());
      state.extdebug = flag;
      assert.throws(() => DurableExecution.restore('effect', JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});

test('a live pause after DEBUG completion retains its skip decision without replaying the handler', async () => {
  const fs = createMemoryFuseFileSystem();
  let handlers = 0;
  const commands = new CommandRegistry([
    { name: 'handler', execute: () => { handlers++; return { exitCode: 1 }; } },
    { name: 'body', execute: () => { assert.fail('Skipped body executed'); } },
  ]);
  const source = 'shopt -s extdebug; trap handler DEBUG; body >/retained';
  const execution = new DurableExecution(source, { fs, commands });
  let reached!: () => void;
  const boundary = new Promise<void>(resolve => { reached = resolve; });
  try {
    await writeFuseFile(fs, '/retained', new TextEncoder().encode('original'));
    const running = execution.run({ onBoundary: event => {
      if (event.kind === 'trap-leave' && event.signal === 'DEBUG') { reached(); return 'pause'; }
    } });
    await boundary; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(handlers, 1); assert.equal(JSON.parse(checkpoint).frames.at(-1).phase, 'finish');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/retained')), 'original');
    execution.resume(); assert.equal((await running).exitCode, 0);
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(handlers, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/retained')), 'original');
  } finally { await fs.destroy(); }
});

test('DEBUG return snapshots reject invalid targets and status before resuming', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -s extdebug; debug() { case $BASH_COMMAND in skip) return 2;; esac; }; trap debug DEBUG; f() { skip; }; f';
  try {
    let execution = new DurableExecution(source, { fs, commands }), checked = false;
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot());
      if (!checked && saved.frames.at(-1)?.interrupt === 'debug') {
        for (const [key, value] of [['target', -1], ['status', 0], ['action', 'exit'], ['argumentRebased', true]]) {
          const state = JSON.parse(execution.snapshot()); state.frames.at(-1)[key as string] = value;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(checked, true); assert.equal(execution.result.exitCode, 2); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) for (const fixture of [
  { body: 'skip | while read -n 1 x; do printf "%s" "$x"; done', status: 0 },
  { body: 'printf abcdefgh | skip', status: 141 },
  { body: 'printf abcdefgh | skip | while read -n 1 x; do printf "%s" "$x"; done', status: 141 },
  { body: 'shopt -s lastpipe; printf abcdefgh | skip', status: 141 },
  { body: 'skip | skip', status: 0 },
  { body: 'skip & wait', status: 0 },
  { body: 'printf abcdefgh | skip & wait "$!"', status: 141 },
  { body: 'skip "$(effect)" >/retained', status: 0 },
  { body: 'f() { printf abcdefgh | skip; effect; }; f', status: 0, decision: 2 },
  { body: 'shopt -s lastpipe; f() { printf abcdefgh | skip; effect; }; f', status: 0, decision: 2 },
]) test(`extdebug releases skipped streaming endpoints: ${fixture.body}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(),
    { name: 'skip', execute: () => { assert.fail('Skipped command executed'); } },
    { name: 'effect', execute: () => { assert.fail('Skipped expansion or body executed'); } },
    { name: 'record', execute: context => { calls++; assert.deepEqual(context.args, [String(fixture.status)]); return { exitCode: 0 }; } }]);
  const source = `shopt -s extdebug; set -o pipefail; debug() { case $BASH_COMMAND in skip*) return ${fixture.decision ?? 1};; esac; }; trap debug DEBUG; ${fixture.body}; record "$?"`;
  try {
    await writeFuseFile(fs, '/retained', new TextEncoder().encode('original'));
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      assert.ok(Object.values(state.pipes).every(pipe => pipe.bytes.length <= 2));
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(calls, 1); assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/retained')), 'original');
    const final = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(final.tasks, {}); assert.deepEqual(final.pipes, {}); assert.deepEqual(final.retainedEndpoints, []);
    assert.ok(final.jobs.every(job => job.status !== null)); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
