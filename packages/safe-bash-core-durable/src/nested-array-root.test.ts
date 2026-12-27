import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; native Bash is not invoked by this suite.
const cases = [
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; read ref <<< 7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ((ref=7)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; unset ref; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; read ref <<< 7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ((ref=7)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; unset ref; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; read ref <<< 7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ((ref=7)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; unset ref; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; read ref <<< 7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ((ref=7)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; unset ref; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ((x=ref)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ((ref+=7)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; let ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ref+=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; printf -v ref %s 7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; export ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; declare ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; getopts a ref -a; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"a\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ((x=ref)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ((ref+=7)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; let ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ref+=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; printf -v ref %s 7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; export ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; declare ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; getopts a ref -a; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ((x=ref)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ((ref+=7)); record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; let ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ref+=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; printf -v ref %s 7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; export ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; declare ref=7; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; getopts a ref -a; record \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -a b=([0]=\"a\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ((x=ref)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ((ref+=7)); record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; let ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ref+=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; printf -v ref %s 7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; export ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; declare ref=7; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; getopts a ref -a; record \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": " declare -n c=b; f(){ local -n b=b ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 1,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\n"
  },
  {
    "source": " declare -n c=b; f(){ local -n b=c ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 1,
    "stdout": "declare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\n"
  },
  {
    "source": "b=5; declare -n c=b; f(){ local -n b=b ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -- b=\"5\"\n"
  },
  {
    "source": "b=5; declare -n c=b; f(){ local -n b=c ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -- b=\"5\"\n"
  },
  {
    "source": "b=(3 4); declare -n c=b; f(){ local -n b=b ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "b=(3 4); declare -n c=b; f(){ local -n b=c ref=\"b[0]\"; declare ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "set -u; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; ((x=ref)); record \"$?\" \"$x\"",
    "status": 127,
    "stdout": ""
  },
  {
    "source": "set -u; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; ((x=ref)); record \"$?\" \"$x\"; }; f",
    "status": 127,
    "stdout": ""
  },
  {
    "source": "set -u; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; ((x=ref)); record \"$?\" \"$x\"",
    "status": 127,
    "stdout": ""
  },
  {
    "source": "set -u; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; ((x=ref)); record \"$?\" \"$x\"; }; f",
    "status": 127,
    "stdout": ""
  },
  {
    "source": "b=(3 4); f(){ local -n b=b ref=\"b[0]\"; declare -i ref; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "b=(3 4); f(){ local -n b=b ref=\"b[0]\"; declare -i ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "b=(3 4); f(){ local -n b=b ref=\"b[0]\"; declare -a ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "b=(3 4); f(){ local -n b=b ref=\"b[0]\"; declare -u ref; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "b=(3 4); f(){ local -n b=b ref=\"b[0]\"; readonly ref=7; declare -p b ref; }; f; declare -p b",
    "status": 0,
    "stdout": "declare -n b=\"b\"\ndeclare -n ref=\"b[0]\"\ndeclare -a b=([0]=\"7\" [1]=\"4\")\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; ref=7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; read ref <<< 7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; ((ref=7)); record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; ((x=ref)); record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; unset ref; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><0>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; printf -v ref %s 7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[i++]\"; export ref=7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; ref=7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": "<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; read ref <<< 7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; ((ref=7)); record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; ((x=ref)); record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; unset ref; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><0>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><0>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; printf -v ref %s 7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; export ref=7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; ref=7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; read ref <<< 7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; ((ref=7)); record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; ((x=ref)); record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; unset ref; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><0>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; printf -v ref %s 7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[i++]\"; export ref=7; record \"$?\" \"$i\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; ref=7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; read ref <<< 7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; ((ref=7)); record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; ((x=ref)); record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<1><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; unset ref; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><0>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><0>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; printf -v ref %s 7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "trap 'record exit \"$i\"' EXIT; i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[i++]\"; export ref=7; record \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "<0><1>\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n<exit><1>\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; readonly ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; readonly ref; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; export -n ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; declare -i ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -ai b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; declare -a ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; declare -g ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; local ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"a[1]\" ref=\"b[0]\"; getopts a ref -a; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"a\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; readonly ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; readonly ref; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; export -n ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; declare -i ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; declare -a ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; declare -g ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; local ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref=\"b[0]\"; getopts a ref -a; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; readonly ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; readonly ref; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; export -n ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; declare -i ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -ai b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; declare -a ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; declare -g ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"7\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; local ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; declare -n b=\"c\" ref=\"b[0]\"; getopts a ref -a; printf \"status=%s\\n\" \"$?\"; declare -p b ref; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a b=([0]=\"a\")\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; readonly ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; readonly ref; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; export -n ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; declare -i ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; declare -a ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; declare -g ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; local ref=7; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref=\"b[0]\"; getopts a ref -a; printf \"status=%s\\n\" \"$?\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); f(){ local -n b=\"a[1]\" ref=\"b[i++]\"; readonly ref=7; printf \"status=%s i=%s\\n\" \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`nested array roots: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
  } finally { await fs.destroy(); }
});

for (const operation of ['read ref <<< 7', '((ref=7))', '((x=ref))']) for (const cancel of [null, 'KILL', 'TERM'] as const) test(`rejected root retains subscript command ownership: ${operation}, signal=${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const values: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { values.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `a=(3 4); f(){ local -n b='a[1]' ref='b[$(index)]'; ${operation}; }; f; record "${'${a[@]}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'substitution-enter') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 0);
    const snapshot = execution.snapshot();
    const saved = JSON.parse(snapshot);
    assert.equal(saved.frames.find((frame: { rejectedRoot?: string }) => frame.rejectedRoot !== undefined).rejectedRoot, 'a[1]');
    for (const rejectedRoot of ['a', 7, { name: 'a' }]) {
      const invalid = JSON.parse(snapshot);
      invalid.frames.find((frame: { rejectedRoot?: string }) => frame.rejectedRoot !== undefined).rejectedRoot = rejectedRoot;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (cancel) execution.deliverSignal(cancel, '0');
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, cancel === 'KILL' ? 137 : cancel === 'TERM' ? 143 : 0);
    assert.equal(effects, cancel ? 0 : 1); assert.deepEqual(values, cancel ? [] : [['3', '4']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr).includes('not a valid identifier'), !cancel && operation !== '((x=ref))');
  } finally { await fs.destroy(); }
});
