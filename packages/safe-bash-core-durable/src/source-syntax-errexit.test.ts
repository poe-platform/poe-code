import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash source syntax failures with active and suppressed errexit.
const cases = [
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;F:0:2;X:0:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; if source /script; then printf yes; else printf no; fi; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;noF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;caughtF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "continuedF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "E:2:2;X:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:2:0;F:0:2;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; if source /script; then printf yes; else printf no; fi; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:2:0;noF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:2:0;caughtF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "continuedF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "E:2:2;X:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "beforeX:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;F:0:2;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; if source /script; then printf yes; else printf no; fi; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;noF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;caughtF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "beforeX:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; f() { source /script; printf continued; }; f || printf caught; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforecontinuedF:0:0;X:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 2,
    "stdout": "beforeE:2:2;X:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner",
    "status": 2,
    "stdout": "X:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "X:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; f() { x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "X:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; (x=temp source /script inner)",
    "status": 2,
    "stdout": "E:2:root:outer:;X:2:root:outer::2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; eval 'x=temp source /script inner'",
    "status": 2,
    "stdout": "X:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< ')'",
    "status": 2,
    "stdout": "X:2:root:outer::0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner",
    "status": 2,
    "stdout": "X:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "X:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; f() { x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "X:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; (x=temp source /script inner)",
    "status": 2,
    "stdout": "E:2:root:outer:;X:2:root:outer::2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; eval 'x=temp source /script inner'",
    "status": 2,
    "stdout": "X:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< ')'",
    "status": 2,
    "stdout": "X:2:root:outer::0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner",
    "status": 2,
    "stdout": "beforeX:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "beforeX:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; f() { x=temp source /script inner; }; f caller",
    "status": 2,
    "stdout": "beforeX:2:inner:temp:source f:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; (x=temp source /script inner)",
    "status": 2,
    "stdout": "beforeE:2:root:outer:;X:2:root:outer::2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; eval 'x=temp source /script inner'",
    "status": 2,
    "stdout": "beforeX:2:inner:temp::0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; set -- root; x=outer; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; trap 'printf \"E:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' ERR; trap 'printf \"X:%s:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< ')'",
    "status": 2,
    "stdout": "X:2:root:outer::0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< ')'; printf final",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf final",
    "status": 0,
    "stdout": "R:257:257;E:2:2;finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script | { while read -r line; do :; done; }; printf final",
    "status": 0,
    "stdout": "finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< 'printf \"unfinished'; printf final",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf final",
    "status": 0,
    "stdout": "R:2:0;E:2:2;finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script | { while read -r line; do :; done; }; printf final",
    "status": 0,
    "stdout": "finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< 'printf before\n)\n'; printf final",
    "status": 2,
    "stdout": "beforeX:2:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf final",
    "status": 0,
    "stdout": "beforeR:257:257;E:2:2;finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script | { while read -r line; do :; done; }; printf final",
    "status": 0,
    "stdout": "finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "set +e\n)",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< 'set +e\n)'; printf final",
    "status": 0,
    "stdout": "R:257:257;E:2:2;finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "set +e\n)",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf final",
    "status": 0,
    "stdout": "R:257:257;E:2:2;finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "set +e\n)",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script | { while read -r line; do :; done; }; printf final",
    "status": 0,
    "stdout": "finalX:0:0;",
    "diagnostic": true
  },
  {
    "body": "set -e\n)",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /dev/stdin <<< 'set -e\n)'; printf final",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": "set -e\n)",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script; printf final",
    "status": 2,
    "stdout": "X:2:0;",
    "diagnostic": true
  },
  {
    "body": "set -e\n)",
    "source": "set -e; trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; trap 'printf \"E:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' ERR; trap 'printf \"X:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' EXIT; source /script | { while read -r line; do :; done; }; printf final",
    "status": 0,
    "stdout": "finalX:0:0;",
    "diagnostic": true
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`source syntax errexit: ${JSON.stringify(fixture.body)}, ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

for (const caller of [false, true]) for (const later of [false, true]) for (const boundary of ['trap-enter', 'before-dispatch'] as const) for (const action of ['resume', 'KILL', 'STOP', 'abort'] as const) test(`fatal source syntax recovery: caller=${caller}, later=${later}, ${boundary}, ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const invocation = 'x=temp source /script inner';
  const source = `set -e; set -- root; x=outer; trap 'record returning' RETURN; trap 'record error' ERR; trap 'record exit "$?" "\${PIPESTATUS[*]}" "$1" "$x" "\${FUNCNAME[*]}"' EXIT; ${caller ? 'f() { ' + invocation + '; }; f caller' : invocation}; record unreachable`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(later ? 'record body\n)\n' : ')'));
    let reached = false;
    for (let count = 0; count < 400; count++) {
      const event = await execution.step();
      if (boundary === 'trap-enter' ? event.kind === 'trap-enter' && event.signal === 'EXIT' : event.kind === 'before-dispatch' && event.args[0] === 'record' && event.args[1] === 'exit') { reached = true; break; }
    }
    assert.ok(reached); assert.deepEqual(rows, later ? [['body']] : []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { kind: string; interrupt?: string }) => frame.kind === 'unwind' && frame.interrupt === 'syntax');
    assert.ok(index >= 0); assert.equal(saved.frames[index].status, 2); assert.equal(saved.frames[index].sourceExit, undefined);
    assert.deepEqual(saved.positional, ['inner']); assert.equal(saved.variables.x, 'temp');
    for (const field of ['status', 'target', 'sourceExit', 'interrupt'] as const) {
      const invalid = JSON.parse(snapshot);
      if (field === 'status') invalid.frames[index].status = 3;
      else if (field === 'target') invalid.frames[index].target = 0;
      else if (field === 'sourceExit') invalid.frames[index].sourceExit = true;
      else invalid.frames[index].interrupt = 'unknown';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('fatal source syntax cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, later ? [['body']] : []);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : 2);
    assert.deepEqual(rows, [...later ? [['body']] : [], ...action === 'KILL' ? [] : [['exit', '2', '0', 'inner', 'temp', caller ? 'source f' : '']]]);
    assert.ok(execution.result.stderr.length > 0);
  } finally { await fs.destroy(); }
});
