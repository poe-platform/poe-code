import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results for conversion and reads through global array name references.
const cases = [
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; ref+=3; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"3\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; export ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; ((ref+=7)); record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"11\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; record \"$((ref))\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\n<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; getopts a ref -a; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"a\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; ref+=3; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"3\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; export ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; declare ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; readonly ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; ((ref+=7)); record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"11\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; record \"$((ref))\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\n<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); declare -n b=a ref=\"b[1]\"; getopts a ref -a; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -A a=([1]=\"4\" [0]=\"3\" )\ndeclare -a b=([1]=\"a\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; ref+=3; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"3\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; read ref <<< changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; printf -v ref %s changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; export ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; declare ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; readonly ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; ((ref+=7)); record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"11\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; record \"$((ref))\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\n<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -ai a=(3 4); declare -n b=a ref=\"b[1]\"; getopts a ref -a; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"a\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; export -A ref=changed; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -Ax b=([1]=\"changed\" )\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -A ref=changed; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -A b=([1]=\"changed\" )\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly -a ref=changed; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -ar b=()\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[i++]\"; i=0; ref=changed; record \"$i\"; declare -p a b",
    "status": 0,
    "stdout": "<1>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[-1]\"; ref=changed; record \"$?\"; declare -p a b",
    "status": 0,
    "stdout": "<0>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1/0]\"; ref=changed; record \"$?\"; declare -p a b",
    "status": 1,
    "stdout": "",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n ref=\"b[1]\"; declare -rn b=a; ref=changed; record \"$?\"; declare -p a b ref",
    "status": 1,
    "stdout": "",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n ref=\"b[1]\"; declare -rn b=a; printf -v ref %s changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -r b\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n ref=\"b[1]\"; f() { local -n b=a; ref=changed; declare -p b; }; f; declare -p a b ref",
    "status": 1,
    "stdout": "declare -a b=([1]=\"changed\")\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; (ref=changed; declare -p b); declare -p a b ref",
    "status": 0,
    "stdout": "declare -a b=([1]=\"changed\")\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; ((ref=7)); declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"7\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; record \"$((ref++))\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"5\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; unset ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "unset b; declare -n ref=\"b[-1]\"; ref=changed; record \"$?\"; declare -p b",
    "status": 1,
    "stdout": "",
    "warnings": 0
  },
  {
    "source": "unset b; declare -n ref=\"b[-1]\"; printf -v ref %s changed; record \"$?\"; declare -p b",
    "status": 1,
    "stdout": "<1>\n",
    "warnings": 0
  },
  {
    "source": "unset b; declare -n ref=\"b[-1]\"; read ref <<< changed; record \"$?\"; declare -p b",
    "status": 1,
    "stdout": "<1>\n",
    "warnings": 0
  },
  {
    "source": "unset b; declare -n ref=\"b[-1]\"; ((ref=7)); record \"$?\"; declare -p b",
    "status": 1,
    "stdout": "<0>\n",
    "warnings": 0
  },
  {
    "source": "declare b; declare -n ref=\"b[-1]\"; ref=changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "declare b; declare -n ref=\"b[-1]\"; printf -v ref %s changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "declare b; declare -n ref=\"b[-1]\"; read ref <<< changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "declare b; declare -n ref=\"b[-1]\"; ((ref=7)); record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\n",
    "warnings": 0
  },
  {
    "source": "b=old; declare -n ref=\"b[-1]\"; ref=changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "b=old; declare -n ref=\"b[-1]\"; printf -v ref %s changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "b=old; declare -n ref=\"b[-1]\"; read ref <<< changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 0
  },
  {
    "source": "b=old; declare -n ref=\"b[-1]\"; ((ref=7)); record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a; declare -n ref=\"b[-1]\"; ref=changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a; declare -n ref=\"b[-1]\"; printf -v ref %s changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a; declare -n ref=\"b[-1]\"; read ref <<< changed; record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"changed\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a; declare -n ref=\"b[-1]\"; ((ref=7)); record \"$?\"; declare -p b",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref='b[$(declare -p b; printf 1)]'; ref=changed; declare -p a b ref",
    "status": 1,
    "stdout": "",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly b; ((ref=7)); record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"7\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly b; export ref=changed; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"changed\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly b; unset ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([key]=4); declare -n b=a ref='b[\"key\"]'; record \"$((ref))\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\ndeclare -A a=([key]=\"4\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[\\\"key\\\"]\"\n",
    "warnings": 0
  },
  {
    "source": "shopt -s assoc_expand_once; declare -A a=([key]=4); declare -n b=a ref='b[\"key\"]'; record \"$((ref))\"; declare -p a b ref",
    "status": 0,
    "stdout": "<4>\ndeclare -A a=([key]=\"4\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[\\\"key\\\"]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); i=0; declare -n b=a ref=\"b[i++]\"; ((ref+=7)); record \"$i\"; declare -p a b ref",
    "status": 0,
    "stdout": "<2>\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b=([1]=\"10\")\ndeclare -n ref=\"b[i++]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; unset ref; unset ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; f() { local -n a=a; unset ref; }; f; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); readonly a; declare -n b=a ref=\"a[1]\"; unset ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); readonly a; declare -n b=a ref=\"a[1]\"; unset -v ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"3\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); readonly a; declare -n b=a ref=\"a[1]\"; unset \"a[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); readonly a; declare -n b=a ref=\"a[1]\"; unset \"b[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); readonly a; declare -n b=a ref=\"a[1]\"; unset ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -Ar a=([0]=\"3\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); readonly a; declare -n b=a ref=\"a[1]\"; unset -v ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -Ar a=([0]=\"3\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); readonly a; declare -n b=a ref=\"a[1]\"; unset \"a[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -Ar a=([1]=\"4\" [0]=\"3\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "declare -A a=([0]=3 [1]=4); readonly a; declare -n b=a ref=\"a[1]\"; unset \"b[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -Ar a=([1]=\"4\" [0]=\"3\" )\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n b=a ref=\"a[1]\"; unset ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n b=a ref=\"a[1]\"; unset -v ref; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n b=a ref=\"a[1]\"; unset \"a[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -r a=\"value\"\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n b=a ref=\"a[1]\"; unset \"b[1]\"; record \"$?\"; declare -p a b ref",
    "status": 0,
    "stdout": "<1>\ndeclare -r a=\"value\"\ndeclare -n b=\"a\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "unset PWD OLDPWD; a=(zero one); readonly a; f() { local -n a=a ref=\"a[1]\"; unset ref; record \"$?\"; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -ar a=([0]=\"zero\")\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[0]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -n ref=\"a[0]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[0]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -n ref=\"a[0]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[1]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -- a=\"value\"\ndeclare -n ref=\"a[1]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[1]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 1,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n ref=\"a[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[-1]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -- a=\"value\"\ndeclare -n ref=\"a[-1]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[-1]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 1,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n ref=\"a[-1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[-2]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -- a=\"value\"\ndeclare -n ref=\"a[-2]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[-2]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 1,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n ref=\"a[-2]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[@]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -- a=\"value\"\ndeclare -n ref=\"a[@]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[@]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 1,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n ref=\"a[@]\"\n",
    "warnings": 0
  },
  {
    "source": "a=value;  declare -n ref=\"a[*]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 0,
    "stdout": "<0>\ndeclare -- a=\"value\"\ndeclare -n ref=\"a[*]\"\n<0><new>\n",
    "warnings": 0
  },
  {
    "source": "a=value; readonly a; declare -n ref=\"a[*]\"; unset ref; record \"$?\"; declare -p a ref; a=new; record \"$?\" \"${a-missing}\"",
    "status": 1,
    "stdout": "<0>\ndeclare -r a=\"value\"\ndeclare -n ref=\"a[*]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -a b\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; export ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; export -n ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -p ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -n ref=\"b[1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -x ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -ax a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -i ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -ai a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -l ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -al a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -a ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -A ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; readonly -a ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; export -a ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -x ref=value; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -ax b=([1]=\"value\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -i ref=7; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -ai b=([1]=\"7\")\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 1
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare +n ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -- ref=\"b[1]\"\n",
    "warnings": 0
  },
  {
    "source": "a=(3 4); declare -n b=a ref=\"b[1]\"; declare -n ref; declare -p a b ref",
    "status": 0,
    "stdout": "declare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n b=\"a\"\ndeclare -n ref=\"b[1]\"\n",
    "warnings": 0
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`global array root: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr).split("removing nameref attribute").length - 1, fixture.warnings);
  } finally { await fs.destroy(); }
});

for (const cancel of [false, true]) test(`global root conversion survives recovery before subscript evaluation, KILL=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=(3 4); i=0; declare -n b=a ref="b[i++]"; ref=changed';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'b') { reached = true; break; }
    }
    assert.ok(reached);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.ok(!saved.namerefs.includes('b')); assert.deepEqual(saved.variables.b, { kind: 'unset' }); assert.equal(saved.variables.i, '0');
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, cancel ? 137 : 0);
    const state = JSON.parse(execution.snapshot());
    assert.deepEqual(state.variables.a.elements, [['0', '3'], ['1', '4']]);
    assert.deepEqual(state.variables.b, cancel ? { kind: 'unset' } : { kind: 'indexed', elements: [['0', 'changed']] });
    assert.equal(state.variables.i, cancel ? '0' : '1'); assert.ok(!state.namerefs.includes('b'));
    assert.equal(new TextDecoder().decode(execution.result.stderr).split('removing nameref attribute').length - 1, 1);
  } finally { await fs.destroy(); }
});
