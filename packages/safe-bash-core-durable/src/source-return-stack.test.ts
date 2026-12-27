import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results normalize the reference fixture path to /script.
// Unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "'printf body', top, extdebug=False, args=False",
    "body": "printf body",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|root|temp||||1|root;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', top, extdebug=False, args=True",
    "body": "printf body",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|inner|temp||||1|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', top, extdebug=True, args=False",
    "body": "printf body",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|root|temp||||0|;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', top, extdebug=True, args=True",
    "body": "printf body",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|inner|temp||||1 0|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', function, extdebug=False, args=False",
    "body": "printf body",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|arg|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', function, extdebug=False, args=True",
    "body": "printf body",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|inner|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', function, extdebug=True, args=False",
    "body": "printf body",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|arg|temp|f|environment|1|2 0|extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'printf body', function, extdebug=True, args=True",
    "body": "printf body",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyR:0|inner|temp|f|environment|1|1 2 0|inner extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', top, extdebug=False, args=False",
    "body": "return 3",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||1|root;A:3:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', top, extdebug=False, args=True",
    "body": "return 3",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1|inner;A:3:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', top, extdebug=True, args=False",
    "body": "return 3",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||0|;A:3:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', top, extdebug=True, args=True",
    "body": "return 3",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1 0|inner;A:3:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', function, extdebug=False, args=False",
    "body": "return 3",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1||;A:3:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', function, extdebug=False, args=True",
    "body": "return 3",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1||;A:3:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', function, extdebug=True, args=False",
    "body": "return 3",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1|2 0|extra arg;A:3:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'return 3', function, extdebug=True, args=True",
    "body": "return 3",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1|1 2 0|inner extra arg;A:3:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', top, extdebug=False, args=False",
    "body": "# comment",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||1|root;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', top, extdebug=False, args=True",
    "body": "# comment",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', top, extdebug=True, args=False",
    "body": "# comment",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||0|;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', top, extdebug=True, args=True",
    "body": "# comment",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1 0|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', function, extdebug=False, args=False",
    "body": "# comment",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', function, extdebug=False, args=True",
    "body": "# comment",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', function, extdebug=True, args=False",
    "body": "# comment",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1|2 0|extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'# comment', function, extdebug=True, args=True",
    "body": "# comment",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1|1 2 0|inner extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', top, extdebug=False, args=False",
    "body": " ",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||1|root;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', top, extdebug=False, args=True",
    "body": " ",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', top, extdebug=True, args=False",
    "body": " ",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||0|;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', top, extdebug=True, args=True",
    "body": " ",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1 0|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', function, extdebug=False, args=False",
    "body": " ",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', function, extdebug=False, args=True",
    "body": " ",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', function, extdebug=True, args=False",
    "body": " ",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1|2 0|extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "' ', function, extdebug=True, args=True",
    "body": " ",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1|1 2 0|inner extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', top, extdebug=False, args=False",
    "body": "",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||1|root;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', top, extdebug=False, args=True",
    "body": "",
    "source": " set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', top, extdebug=True, args=False",
    "body": "",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|root|temp||||0|;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', top, extdebug=True, args=True",
    "body": "",
    "source": "shopt -s extdebug; set -- root; x=outer; trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp||||1 0|inner;A:0:root:outer;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', function, extdebug=False, args=False",
    "body": "",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', function, extdebug=False, args=True",
    "body": "",
    "source": " set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1||;A:0:arg:outer;R:0|arg|outer|f|environment|1||;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', function, extdebug=True, args=False",
    "body": "",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|arg|temp|f|environment|1|2 0|extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  },
  {
    "name": "'', function, extdebug=True, args=True",
    "body": "",
    "source": "shopt -s extdebug; set -- root; x=outer; f() { trap 'printf \"R:%s|%s|%s|%s|%s|%s|%s|%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\" \"${BASH_SOURCE[*]}\" \"${BASH_LINENO[*]}\" \"${BASH_ARGC[*]}\" \"${BASH_ARGV[*]}\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg extra; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "R:0|inner|temp|f|environment|1|1 2 0|inner extra arg;A:0:arg:outer;R:0|arg|outer|f|environment|1|2 0|extra arg;F:0:root:outer",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`source RETURN stacks: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let step = 0; step < 5000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const empty of [false, true]) for (const action of ['resume', 'host', 'KILL', 'STOP', 'abort'] as const) test(`source argument frame outlives identity across recovery: empty=${empty}, ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `shopt -s extdebug; set -- root; trap 'record host "$1" "\${FUNCNAME[*]}" "\${BASH_ARGC[*]}"' USR1; f() { trap 'record returning "\${FUNCNAME[*]}" "\${BASH_ARGC[*]}" "\${BASH_ARGV[*]}" "$1"' RETURN; source /script inner; record after "\${FUNCNAME[*]}" "\${BASH_ARGC[*]}" "\${BASH_ARGV[*]}" "$1"; }; f arg extra; record final "\${FUNCNAME[*]}" "\${BASH_ARGC[*]}" "\${BASH_ARGV[*]}" "$1"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(empty ? '' : 'record body'));
    let reached = false;
    for (let count = 0; count < 400; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'RETURN') { reached = true; break; }
    }
    assert.ok(reached); assert.deepEqual(rows, empty ? [] : [['body']]); assert.equal(execution.files.size, 0);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'source');
    assert.ok(index >= 0); assert.equal(saved.frames[index].phase, 'finish');
    assert.equal(saved.frames[index].stacked, undefined); assert.equal(saved.frames[index].argumentCount, 1);
    assert.deepEqual(saved.variables.FUNCNAME.elements, [['0', 'f']]);
    assert.deepEqual(saved.variables.BASH_ARGC.elements, [['0', '1'], ['1', '2'], ['2', '0']]);
    for (const mutation of ['stacked', 'count', 'phase', 'caller'] as const) {
      const invalid = JSON.parse(snapshot);
      if (mutation === 'stacked') invalid.frames[index].stacked = true;
      if (mutation === 'count') delete invalid.frames[index].argumentCount;
      if (mutation === 'phase') invalid.frames[index].phase = 'body';
      if (mutation === 'caller') invalid.frames.find((frame: { kind: string }) => frame.kind === 'call').argumentCount = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('source argument cleanup cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, empty ? [] : [['body']]);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR1');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : 0);
    assert.deepEqual(rows, [...empty ? [] : [['body']], ...action === 'KILL' ? [] : [
      ['returning', 'f', '1 2 0', 'inner extra arg', 'inner'], ...action === 'host' ? [['host', 'inner', 'f', '1 2 0']] : [],
      ['after', 'f', '2 0', 'extra arg', 'arg'], ['returning', 'f', '2 0', 'extra arg', 'arg'], ['final', '', '0', '', 'root'],
    ]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
