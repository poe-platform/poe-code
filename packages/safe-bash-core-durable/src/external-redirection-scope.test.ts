import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; cat is an external executable in the reference run.
const cases = [
  {"body": "cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "mode": "direct", "expected": {"status": 0, "stdout": "0\nVAR:0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "eval 'i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "VAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat > \"${x:=/result}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "VAR:unset", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; cat <<< \"${x:=value}$missing\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "VAR:unset:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "readonly x; cat <<< \"${x:=value}\"; printf AFTER", "source": "readonly x; cat <<< \"${x:=value}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "readonly x; cat <<< \"${x:=value}\"; printf AFTER", "source": "eval 'readonly x; cat <<< \"${x:=value}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "readonly x; cat <<< \"${x:=value}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "readonly x; cat <<< \"${x:=value}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER", "source": "set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER", "source": "eval 'set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; a=(ok); cat <<< \"${a[missing]}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER", "source": "a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER", "source": "eval 'a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "a=(ok); cat <<< \"${a[1/0]}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER", "source": "set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER", "source": "eval 'set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; declare -i x; cat <<< \"${x:=missing}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "x=abc; cat <<< \"${!x}\"; printf AFTER", "source": "x=abc; cat <<< \"${!x}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "\nAFTER", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=abc; cat <<< \"${!x}\"; printf AFTER", "source": "eval 'x=abc; cat <<< \"${!x}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "\nAFTER:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=abc; cat <<< \"${!x}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "\nAFTER:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=abc; cat <<< \"${!x}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "\nAFTER:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER", "source": "x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER", "source": "eval 'x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "x=\"a[missing]\"; set -u; cat <<< \"${!x}\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "mode": "direct", "expected": {"status": 0, "stdout": "0\nVAR:0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "eval 'i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; cat <<< \"$((i++))\"; printf \"VAR:%s\" \"$i\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "0\nVAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"", "source": "i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"", "mode": "direct", "expected": {"status": 0, "stdout": "0\nSTATUS:1:VAR:0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"", "source": "eval 'i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "0\nSTATUS:1:VAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "0\nSTATUS:1:VAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "i=0; ! cat <<< \"$((i++))\"; printf \"STATUS:%s:VAR:%s\" \"$?\" \"$i\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "0\nSTATUS:1:VAR:0:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"", "source": "set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"", "mode": "direct", "expected": {"status": 0, "stdout": "STATUS:0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"", "source": "eval 'set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "STATUS:0:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "STATUS:0:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -u; ! cat <<< \"$missing\"; printf \"STATUS:%s\" \"$?\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "STATUS:0:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "set -e; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"", "source": "cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nFD:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"", "source": "eval 'cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nFD:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nFD:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< value; printf \"FD:%s\" \"${fd-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nFD:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"", "source": "cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "3\nFD:unset:VAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"", "source": "eval 'cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "3\nFD:unset:VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "3\nFD:unset:VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "cat {fd}>/result <<< \"$((i=3))\"; printf \"FD:%s:VAR:%s\" \"${fd-unset}\" \"${i-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "3\nFD:unset:VAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"", "source": "a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"", "mode": "direct", "expected": {"status": 0, "stdout": "4\nVAR:4", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"", "source": "eval 'a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "4\nVAR:4:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "4\nVAR:4:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "a=(4); cat <<< \"$((a[0]++))\"; printf \"VAR:%s\" \"${a[0]}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "4\nVAR:4:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"", "source": "declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"", "source": "eval 'declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -A a; cat <<< \"${a[key]:=value}\"; printf \"VAR:%s\" \"${a[key]-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "4\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "eval 'declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "4\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "4\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -i x; cat <<< \"${x:=4}\"; printf \"VAR:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "4\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"", "source": "declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"", "source": "eval 'declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "declare -n x=target; cat <<< \"${x:=value}\"; printf \"VAR:%s\" \"${target-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"", "source": "x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"", "mode": "direct", "expected": {"status": 0, "stdout": "before\nVAR:before", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"", "source": "eval 'x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "before\nVAR:before:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "before\nVAR:before:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"$x\"; printf \"VAR:%s\" \"$x\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "before\nVAR:before:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"", "source": "x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "value\nVAR:before:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"", "source": "eval 'x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "value\nVAR:before:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "value\nVAR:before:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "x=before; x=prefix cat <<< \"${y:=value}\"; printf \"VAR:%s:%s\" \"$x\" \"${y-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "value\nVAR:before:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"", "source": "f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"", "mode": "direct", "expected": {"status": 0, "stdout": "3\nLOCAL:beforeROOT:unset", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"", "source": "eval 'f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "3\nLOCAL:beforeROOT:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "3\nLOCAL:beforeROOT:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "f(){ local x=before; cat <<< \"$((x=3))\"; printf \"LOCAL:%s\" \"$x\"; }; f; printf \"ROOT:%s\" \"${x-unset}\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "3\nLOCAL:beforeROOT:unset:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "ERR:1AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "eval 'trap '\\''printf ERR:%s \"$?\"'\\'' ERR; cat <<< \"$((1/0))\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -E; trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "set -E; trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "mode": "direct", "expected": {"status": 0, "stdout": "ERR:1AFTER", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -E; trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "eval 'set -E; trap '\\''printf ERR:%s \"$?\"'\\'' ERR; cat <<< \"$((1/0))\"; printf AFTER'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -E; trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "set -E; trap 'printf ERR:%s \"$?\"' ERR; cat <<< \"$((1/0))\"; printf AFTER", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "ERR:1AFTER:status=0", "diagnostic": true, "warnings": 0, "markers": 0, "copies": 0}},
  {"body": "parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"", "source": "parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"", "mode": "direct", "expected": {"status": 0, "stdout": "0:0\nPARENT:1", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"", "source": "eval 'parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"'; printf ':status=%s' \"$?\"", "mode": "eval", "expected": {"status": 0, "stdout": "0:0\nPARENT:1:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"", "source": "source /script; printf ':status=%s' \"$?\"", "mode": "source", "expected": {"status": 0, "stdout": "0:0\nPARENT:1:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
  {"body": "parent=$BASHPID; cat <<< \"$((BASHPID==parent)):$BASH_SUBSHELL\"; printf \"PARENT:%s\" \"$((BASHPID==parent))\"", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "mode": "stream", "expected": {"status": 0, "stdout": "0:0\nPARENT:1:status=0", "diagnostic": false, "warnings": 0, "markers": 0, "copies": 1}},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`external redirection scope: ${index}, ${fixture.mode}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let copies = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.expected.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.expected.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.expected.diagnostic); assert.equal(copies, fixture.expected.copies);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) test(`external redirection ${signal} terminates the child and retains the caller`, async () => {
  const fs = createMemoryFuseFileSystem(); let copies = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute() { copies++; return { exitCode: 0 }; } }]);
  const source = 'x=parent; trap \'printf "EXIT:%s:%s" "$?" "$x"\' EXIT; cat <<< "${x:=child}"; printf "AFTER:%s:%s" "$?" "$x"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-here-string') { reached = true; break; }
    assert.ok(reached);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    execution.deliverSignal(signal);
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), `AFTER:${signal === 'KILL' ? 137 : 143}:parentEXIT:0:parent`);
    assert.equal(copies, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const [source, stdout] of [
  ['f(){ ((n--)); if ((n>0)); then ! cat <<< "$(f)"; printf ":%s" "$?"; else printf end; fi; }; n=3; f', 'end\n:1\n:1'],
  ['f(){ ((n--)); if ((n>0)); then ! cat <<< "$(f)" || printf failed; else printf end; fi; }; n=3; f', 'end\nfailed\nfailed'],
] as const) for (const restore of [false, true]) test(`recursive external redirection owns its negation: ${source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let copies = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout); assert.equal(copies, 2);
  } finally { await fs.destroy(); }
});

for (const [command, stdout] of [
  ['cat <<< value', 'value\n:0:0'],
  ['! cat <<< value', 'value\n:1:0'],
  ['! cat </missing', ':0:1'],
  ['cat <<< value && printf yes', 'value\nyes:0:0'],
  ['! cat <<< value || printf no', 'value\nno:0:0'],
] as const) for (const restore of [false, true]) test(`monitored external redirection status: ${command}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = `set -m; ${command}; printf ":%s:%s" "$?" "\${PIPESTATUS[*]}"`;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const expression of ['$((1/0))', '${missing:?required}', '${x@z}']) for (const restore of [false, true])
  test(`failed external redirection consumes one command admission: ${expression}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([{ name: 'cat', execute() { calls++; return { exitCode: 0 }; } }]);
    const source = `cat <<< "${expression}"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, env: { x: 'abc' }, limits: { maxCommands: 1 } });
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxCommands: 100 } });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, expression === '$((1/0))' ? 1 : 127);
      assert.equal(calls, 0); assert.ok(execution.result.stderr.length);
      const state = JSON.parse(execution.snapshot()); assert.equal(state.commands, 1); assert.equal(state.limits.maxCommands, 1);
    } finally { await fs.destroy(); }
  });

test('external redirection snapshots reject contradictory scope ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'cat <<< value';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'subshell-enter') { reached = true; break; }
    assert.ok(reached);
    const snapshot = execution.snapshot();
    for (const change of [{ externalRedirection: false }, { externalRedirection: undefined }, { redirectionOnly: true }, { redirecting: true }, { redirectFailure: true }, { phase: 'body' }]) {
      const value = JSON.parse(snapshot); Object.assign(value.frames.at(-1), change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(value), { fs, commands }), /Invalid durable shell snapshot/);
    }
    for (const change of [{ index: 1 }, { admitted: false }, { phase: 'body' }]) {
      const value = JSON.parse(snapshot); Object.assign(value.frames.at(-3), change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(value), { fs, commands }), /Invalid durable shell snapshot/);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 127);
  } finally { await fs.destroy(); }
});

