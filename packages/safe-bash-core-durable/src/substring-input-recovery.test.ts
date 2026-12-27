import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 negative substring lengths and input-unit recovery.
const cases = [
  {"body": "x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "SAMENEXT", "copies": 0},
  {"body": "x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "SAMENEXT", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "SAMENEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf X <<EOF; printf SAME\n${x:0:-9}\nEOF\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "direct", "source": "x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "eval", "source": "eval 'x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "direct", "source": "x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "status": 0, "stdout": "<>NEXT", "copies": 0},
  {"body": "x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "eval", "source": "eval 'x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "direct", "source": "x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "status": 0, "stdout": "NO", "copies": 0},
  {"body": "x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "eval", "source": "eval 'x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "direct", "source": "x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "status": 0, "stdout": "OR", "copies": 0},
  {"body": "x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "eval", "source": "eval 'x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "direct", "source": "x=abc\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "status": 0, "stdout": "NEXTEXIT", "copies": 0},
  {"body": "x=abc\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\ntrap '\\''printf EXIT'\\'' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "direct", "source": "x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT'; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "direct", "source": "x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "status": 0, "stdout": "<>NEXT", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "direct", "source": "x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "status": 0, "stdout": "NO", "copies": 0},
  {"body": "x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "eval", "source": "eval 'x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -e\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "direct", "source": "x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "status": 0, "stdout": "OR", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "eval", "source": "eval 'x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -e\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -e\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "status": 0, "stdout": "NEXTEXIT", "copies": 0},
  {"body": "x=abc\nset -e\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\ntrap '\\''printf EXIT'\\'' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -e\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -e\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -e\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "direct", "source": "x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "direct", "source": "x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "status": 0, "stdout": "<>NEXT", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "direct", "source": "x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "status": 0, "stdout": "NO", "copies": 0},
  {"body": "x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "eval", "source": "eval 'x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -u\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "direct", "source": "x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "status": 0, "stdout": "OR", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "eval", "source": "eval 'x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -u\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "status": 0, "stdout": "NEXTEXIT", "copies": 0},
  {"body": "x=abc\nset -u\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\ntrap '\\''printf EXIT'\\'' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -u\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -u\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -u\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"%s\" \"${x:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nf(){ local local=held; printf \"%s\" \"${x:0:-9}\"; printf BAD; }; f; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "direct", "source": "x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT'; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\n( printf \"%s\" \"${x:0:-9}\"; printf BAD ); printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 1, "stdout": "", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "direct", "source": "x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "status": 0, "stdout": "<>NEXT", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nprintf \"<%s>\" \"$(printf \"%s\" \"${x:0:-9}\"; printf BAD)\"; printf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "<>NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "direct", "source": "x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "status": 0, "stdout": "NO", "copies": 0},
  {"body": "x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "eval", "source": "eval 'x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\nif cat <<EOF\n${x:0:-9}\nEOF\nthen printf YES; else printf NO; fi", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NO:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "direct", "source": "x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "status": 0, "stdout": "OR", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "eval", "source": "eval 'x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\ncat <<EOF || printf OR\n${x:0:-9}\nEOF", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "OR:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "status": 0, "stdout": "NEXTEXIT", "copies": 0},
  {"body": "x=abc\nset -eu\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\ntrap '\\''printf EXIT'\\'' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -eu\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -eu\ntrap 'printf EXIT' EXIT\nprintf \"%s\" \"${x:0:-9}\"\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0EXIT", "copies": 0},
  {"body": "x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "direct", "source": "x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "status": 0, "stdout": "NEXT", "copies": 0},
  {"body": "x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "eval", "source": "eval 'x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT'; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "source", "source": "source /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
  {"body": "x=abc\nset -eu\na=(abcd efgh); printf \"%s\" \"${a[@]:0:-9}\"; printf SAME\nprintf NEXT", "mode": "stream", "source": "source /dev/stdin < /script; printf ':status=%s' \"$?\"", "status": 0, "stdout": "NEXT:status=0", "copies": 0},
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`substring expansion recovery: ${index}, ${fixture.mode}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let copies = 0;
  const commands = new CommandRegistry([createPrintfCommand(),
    { name: 'cat', async execute(context) { copies++; for await (const chunk of context.stdin!) await context.stdout.write(chunk); return { exitCode: 0 }; } },
  ]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    assert.ok(diagnostic.length > 0); assert.equal(copies, fixture.copies);
  } finally { await fs.destroy(); }
});

for (const external of [false, true]) for (const boundary of ['before-parameter-slice', 'before-unwind'] as const)
  for (const action of ['resume', 'STOP', 'KILL', 'abort'] as const) test(`substring recovery preserves effects: external=${external}, ${boundary}, ${action}`, async () => {
    const fs = createMemoryFuseFileSystem(); let effects = 0, dispatches = 0;
    const rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'effect', execute() { effects++; return { exitCode: 0 }; } },
      { name: 'probe', execute() { dispatches++; return { exitCode: 0 }; } },
      { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = 'x=abc; '+(external ? 'probe <<EOF; record after\n$(effect)${x:0:-9}\nEOF' : ': "$(effect)${x:0:-9}"; record skipped\nrecord after');
    let execution = new DurableExecution(source, { fs, commands });
    try {
      let reached = false;
      for (let count = 0; count < 200; count++) if ((await execution.step()).kind === boundary) { reached = true; break; }
      assert.ok(reached); assert.equal(effects, 1); assert.equal(dispatches, 0); assert.deepEqual(rows, []);
      const snapshot = execution.snapshot();
      if (action === 'abort') {
        const controller = new AbortController();
        const abandoned = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
        controller.abort(); await assert.rejects(abandoned.run(), error => error === controller.signal.reason);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
      if (action === 'STOP') {
        execution.deliverSignal('STOP'); assert.equal((await execution.step()).kind, 'signal');
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
      } else if (action === 'KILL') execution.deliverSignal('KILL');
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, action === 'KILL' && !external ? 137 : 0);
      assert.equal(effects, 1); assert.equal(dispatches, 0); assert.deepEqual(rows, action === 'KILL' && !external ? [] : [['after']]);
      assert.equal(new TextDecoder().decode(execution.result.stderr).split('substring expression < 0').length - 1, action === 'KILL' && boundary === 'before-parameter-slice' ? 0 : 1);
    } finally { await fs.destroy(); }
  });

for (const external of [false, true]) test(`substring discard snapshots validate destination ownership: external=${external}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=abc; '+(external ? 'probe <<EOF; :\n${x:0:-9}\nEOF' : ': "${x:0:-9}"\n:');
  try {
    const execution = new DurableExecution(source, { fs, commands });
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-unwind') { reached = true; break; }
    assert.ok(reached);
    const snapshot = execution.snapshot();
    for (const change of [{ target: -1 }, { target: 1 }, { status: 0 }, { interrupt: 'nounset' }, { interrupt: 'readonly' }]) {
      const state = JSON.parse(snapshot); Object.assign(state.frames.at(-1), change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    if (external) {
      const state = JSON.parse(snapshot), target = state.frames.at(-1).target;
      for (const change of [{ kind: 'script' }, { phase: 'body' }, { command: 1 }]) {
        const changed = JSON.parse(snapshot); Object.assign(changed.frames[target - 1], change);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
      }
    }
    await DurableExecution.restore(source, snapshot, { fs, commands }).run();
  } finally { await fs.destroy(); }
});
