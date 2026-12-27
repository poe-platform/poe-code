import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; native Bash is not invoked by this suite.
const cases = [
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-1]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-1]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-1]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[-2]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[-2]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[-2]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[@]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[@]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[@]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[*]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[*]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[*]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[1/0]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[1/0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[1/0]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[1/0]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"a[1]\" ref='b[i++]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"a[1]\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[i++]'; read ref <<< 7; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[i++]'; ((ref=7)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[i++]'; ((x=ref)); printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=1 i=1\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "i=0; a=(3 4); declare -n c=b; f(){ local -n b=\"c\" ref='b[i++]'; unset ref; printf 'status=%s i=%s\\n' \"$?\" \"$i\"; declare -p b ref; }; f; declare -p a",
    "status": 0,
    "stdout": "status=0 i=0\ndeclare -n b=\"c\"\ndeclare -n ref=\"b[i++]\"\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[@]\"; ((ref+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[*]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[*]\"\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[*]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[*]\"\n"
  },
  {
    "source": "a=(3 4); declare -n ref=\"a[*]\"; ((ref+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[*]\"\n"
  },
  {
    "source": "declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 1,
    "stdout": "status=1\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 1,
    "stdout": "status=0\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 127,
    "stdout": ""
  },
  {
    "source": "set -u;declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 1,
    "stdout": "status=0\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=3;declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -- a=\"3\"\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=3;declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -- a=\"3\"\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;a=3;declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -- a=\"3\"\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;a=3;declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -- a=\"3\"\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4);declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4);declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;a=(3 4);declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;a=(3 4);declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;declare -A a=([@]=2 [*]=3);declare -n ref=\"a[@]\"; ((x=ref)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "set -u;declare -A a=([@]=2 [*]=3);declare -n ref=\"a[@]\"; ((ref=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "a=(3 4);((a[@])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[@]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[@]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[*])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[*]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[*]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[@])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[@]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"7\" )\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[@]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"9\" )\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[*])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[*]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"7\" [\"@\"]=\"2\" )\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3);((a[*]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"10\" [\"@\"]=\"2\" )\n"
  },
  {
    "source": "a=(3 4);((a[@]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -ar a=(3 4);((a[@]=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[@]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -ar a=(3 4);((a[@]+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((a[@]++)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -ar a=(3 4);((a[@]++)); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=1\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "a=(3 4);((++a[@])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -a a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -ar a=(3 4);((++a[@])); printf \"status=%s\\n\" \"$?\"; declare -p a",
    "status": 0,
    "stdout": "status=0\ndeclare -ar a=([0]=\"3\" [1]=\"4\")\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3); declare -n ref=\"a[@]\"; ((ref+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[@]\"\n"
  },
  {
    "source": "declare -A a=([@]=2 [*]=3); declare -n ref=\"a[*]\"; ((ref+=7)); printf \"status=%s\\n\" \"$?\"; declare -p a ref",
    "status": 0,
    "stdout": "status=0\ndeclare -A a=([\"*\"]=\"3\" [\"@\"]=\"2\" )\ndeclare -n ref=\"a[*]\"\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`nested root subscripts: ${fixture.source}, restore=${restore}`, async () => {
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

for (const signal of [null, 'KILL', 'TERM'] as const) test(`whole-array subscript warning survives restore and ${signal}`, async () => {
  const fs = createMemoryFuseFileSystem(), values: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { values.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=(3 4); ((a[@]+=7)); record "${'${a[@]}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-arithmetic-error') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(execution.result.stderr.length, 0);
    const snapshot = execution.snapshot();
    for (const key of ['0', '', 'other']) {
      const invalid = JSON.parse(snapshot);
      invalid.frames.find((frame: { kind: string }) => frame.kind === 'arithmetic-reference').key = key;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (signal) execution.deliverSignal(signal, '0');
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, signal === 'KILL' ? 137 : signal === 'TERM' ? 143 : 0);
    assert.deepEqual(values, signal ? [] : [['3', '4']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), signal ? '' : 'a[@]: bad array subscript\na[@]: bad array subscript\n');
  } finally { await fs.destroy(); }
});

