import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. Reference shells are never run in the test suite.
const cases = [
  {
    "source": "BASH_SUBSHELL=8; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<8>\n<9>\n<8>\ndeclare -- BASH_SUBSHELL=\"8\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=-2; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<-2>\n<-1>\n<-2>\ndeclare -- BASH_SUBSHELL=\"-2\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=2+3; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=abc; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=2147483648; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<-2147483648>\n<-2147483647>\n<-2147483648>\ndeclare -- BASH_SUBSHELL=\"-2147483648\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=4294967295; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<-1>\n<0>\n<-1>\ndeclare -- BASH_SUBSHELL=\"-1\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=4294967296; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=9223372036854775808; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL+=3; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<3>\n<4>\n<3>\ndeclare -- BASH_SUBSHELL=\"3\"\n",
    "stderr": ""
  },
  {
    "source": "declare -i BASH_SUBSHELL=2+3; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -i BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "unset BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 1,
    "stdout": "<>\n<>\n<>\n",
    "stderr": "declare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "readonly BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\ndeclare -r BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=(x y); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<x>\n<x>\n<x>\ndeclare -a BASH_SUBSHELL=([0]=\"x\" [1]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "declare -a BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\ndeclare -a BASH_SUBSHELL=([0]=\"0\")\n",
    "stderr": ""
  },
  {
    "source": "declare -A BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\ndeclare -A BASH_SUBSHELL=([0]=\"0\" )\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<>\n<>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL=8; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<8>\n<8>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL=8; declare -g BASH_SUBSHELL=4; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<8>\n<8>\n<4>\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL=8; unset BASH_SUBSHELL; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<>\n<>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -i BASH_SUBSHELL=8; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<8>\n<8>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -n ref=BASH_SUBSHELL; ref=4; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<4>\n<5>\n<4>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; { printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; }; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; printf \"%s\\n\" \"$(printf \"<%s>\\n\" \"$BASH_SUBSHELL\")\"; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; { printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; } & wait; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; { printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; } | cat; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; cat <(printf \"<%s>\\n\" \"$BASH_SUBSHELL\"); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; shopt -s lastpipe; : | printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; f(){ printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; }; f; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; eval 'printf \"<%s>\\n\" \"$BASH_SUBSHELL\"'; printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<0>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\"; (printf \"<%s>\\n\" \"$BASH_SUBSHELL\")); printf \"<%s>\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "<0>\n<1>\n<2>\n<0>\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; }",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ); }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait; }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait; }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat; }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait; }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f; }",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "{ printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\"; }",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } )",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "( ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f )",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "( printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\" )",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; } & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ); } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait; } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait; } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat; } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait; } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f; } & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\"; } & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } ) & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "( ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "( f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f ) & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "( printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\" ) & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; } | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ); } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait; } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait; } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat; } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait; } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f; } | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\"; } | cat",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; } | cat & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ); } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait; } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait; } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat; } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait; } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "{ f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f; } | cat & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "{ printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\"; } | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "f(){ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ); }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ ( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ { printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$({ printf \"%s\\n\" \"$BASH_SUBSHELL\"; })\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(( printf \"%s\\n\" \"$BASH_SUBSHELL\" ))\"",
    "status": 1,
    "stdout": "",
    "stderr": "printf %s\\n 0 : syntax error: invalid arithmetic operator (error token is \"\\n 0 \")\n"
  },
  {
    "source": "printf \"%s\\n\" \"$({ printf \"%s\\n\" \"$BASH_SUBSHELL\"; } & wait)\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(( printf \"%s\\n\" \"$BASH_SUBSHELL\" ) & wait)\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$({ printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat)\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$({ printf \"%s\\n\" \"$BASH_SUBSHELL\"; } | cat & wait)\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f)\"",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(printf \"%s\\n\" \"$(printf \"%s\\n\" \"$BASH_SUBSHELL\")\")\"",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "coproc { printf \"%s\\n\" \"$BASH_SUBSHELL\"; read -r hold; }; read -r depth <&\"${COPROC[0]}\"; printf \"%s\\n\" \"$depth\"; printf \"x\\n\" >&\"${COPROC[1]}\"; wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "coproc ( printf \"%s\\n\" \"$BASH_SUBSHELL\"; read -r hold ); read -r depth <&\"${COPROC[0]}\"; printf \"%s\\n\" \"$depth\"; printf \"x\\n\" >&\"${COPROC[1]}\"; wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "coproc { ( printf \"%s\\n\" \"$BASH_SUBSHELL\"; read -r hold ); }; read -r depth <&\"${COPROC[0]}\"; printf \"%s\\n\" \"$depth\"; printf \"x\\n\" >&\"${COPROC[1]}\"; wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "coproc { printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat; read -r hold; }; read -r depth <&\"${COPROC[0]}\"; printf \"%s\\n\" \"$depth\"; printf \"x\\n\" >&\"${COPROC[1]}\"; wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$BASH_SUBSHELL\" & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat & wait",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; f | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "declare -p BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "printf -v x \"%s\" \"$BASH_SUBSHELL\" | cat; declare -p x",
    "status": 1,
    "stdout": "",
    "stderr": "declare: x: not found\n"
  },
  {
    "source": "printf \"%s\\n\" \"$(printf \"%s\" \"$BASH_SUBSHELL\")\" | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8 printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$BASH_SUBSHELL\" > >(cat)",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "(printf \"%s\\n\" \"$BASH_SUBSHELL\") | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat; printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "0\n0\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$((BASH_SUBSHELL=8))\" | cat; printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "8\n0\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8 printf \"%s\\n\" \"$BASH_SUBSHELL\" | cat; printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "0\n0\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8 | cat; printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "status": 0,
    "stdout": "0\n1\n",
    "stderr": ""
  },
  {
    "source": "cat <<EOF | cat & wait\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "status": 0,
    "stdout": "1\n2\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(printf \"%s\" \"$BASH_SUBSHELL\")\" | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "printf \"%s\\n\" \"$(printf \"%s\" \"$BASH_SUBSHELL\")\" | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf \"%s\\n\" \"$BASH_SUBSHELL\"; }; BASH_SUBSHELL=8 f | cat; printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "8\n0\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8; printf \"%s\\n\" \"${BASH_SUBSHELL:=3}\" | cat",
    "status": 0,
    "stdout": "8\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8; : | { printf \"%s\\n\" \"$BASH_SUBSHELL\"; }",
    "status": 0,
    "stdout": "9\n",
    "stderr": ""
  },
  {
    "source": "shopt -s lastpipe; : | printf \"%s\\n\" \"$BASH_SUBSHELL\"",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "cat < <(printf \"%s\\n\" \"$BASH_SUBSHELL\") | cat",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "cat < <(printf \"%s\\n\" \"$BASH_SUBSHELL\") | cat & wait",
    "status": 0,
    "stdout": "2\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=8; : 2> >(printf \"%s\\n\" \"$BASH_SUBSHELL\") | cat",
    "status": 0,
    "stdout": "10\n",
    "stderr": ""
  },
  {
    "source": "f(){ cat; }; cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "0\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; command cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "0\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; command -p cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "0\n1\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; exec cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "1\n2\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; printf \"%s\\n\" \"$BASH_SUBSHELL\" <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; : <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; builtin : <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; command : <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; eval 'cat' <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "1\n2\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; f <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "1\n2\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ cat; }; BASH_SUBSHELL=8 cat <<EOF | cat\n$BASH_SUBSHELL\n$(printf \"%s\" \"$BASH_SUBSHELL\")\nEOF",
    "stdout": "0\n1\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`subshell depth ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute: async context => {
    if (!context.args.length) for await (const bytes of context.stdin) await context.stdout.write(bytes);
    for (const path of context.args) {
      const file = await openFuseFile(context.fs, path, { flag: 'r' });
      try {
        for (;;) {
          const bytes = await context.fs.read(file.ino, file.fh, 0n, 1);
          if (!bytes.length) break;
          await context.stdout.write(bytes);
        }
      } finally { await file.release(); }
    }
    return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200; count++) {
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
