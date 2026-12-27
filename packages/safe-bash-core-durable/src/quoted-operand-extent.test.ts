import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 lexical operand boundaries; native tools are not run here.
const cases = [
  {"source": "printf %s \"${v:-'a}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching `''\n", "status": 2},
  {"source": "v=selected; printf %s \"${v:-'a}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching `''\n", "status": 2},
  {"source": "printf %s \"${v:-'a\\'b}}\"; printf :done", "stdout": "'a\\'b}:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\\'b}}\"; printf :done", "stdout": "selected}:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a\"b}c'}\"; printf :done", "stdout": "'ab}c':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\"b}c'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a}b\"c\"'}\"; printf :done", "stdout": "'a}bc':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a}b\"c\"'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a\\'}b'}\"; printf :done", "stdout": "'a\\'b'}:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\\'}b'}\"; printf :done", "stdout": "selectedb'}:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a${u:-'}'}b'}\"; printf :done", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:-'a${u:-'}'}b'}\"; printf :done", "stdout": "selected'}b'}:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a\\}b'}\"; printf :done", "stdout": "'a}b':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\\}b'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a${u:-\"}\"}b'}\"; printf :done", "stdout": "'a}b':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a${u:-\"}\"}b'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a$(printf '}')b'}\"; printf :done", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:-'a$(printf '}')b'}\"; printf :done", "stdout": "selected')b'}:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a`printf '}'`b'}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching ``'\n", "status": 2},
  {"source": "v=selected; printf %s \"${v:-'a`printf '}'`b'}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching ``'\n", "status": 2},
  {"source": "printf %s \"${v:-'a<( printf '}' )b'}\"; printf :done", "stdout": "'a<( printf '' )b'}:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a<( printf '}' )b'}\"; printf :done", "stdout": "selected' )b'}:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${u:-<( printf a )}'}\"; printf :done", "stdout": "'<( printf a )':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'${u:-<( printf a )}'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${u:-'$x'}'}\"; printf :done", "stdout": "'''':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'${u:-'$x'}'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${u:-\"$x\"}'}\"; printf :done", "stdout": "'':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'${u:-\"$x\"}'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a\\\"b}c'}\"; printf :done", "stdout": "'a\"b}c':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\\\"b}c'}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a}b'c}\"; printf :done", "stdout": "'a}b'c:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a}b'c}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a}b'\"c\"}\"; printf :done", "stdout": "'a}b'c:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a}b'\"c\"}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a}b'${u:-z}}\"; printf :done", "stdout": "'a}b'z:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a}b'${u:-z}}\"; printf :done", "stdout": "selected:done", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v='a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':'ab}c'", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v='a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:='a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "'ab}c':'ab}c'", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:='a\"b}c'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "v=selected; printf %s \"${v-'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "selected'}b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "'}b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "printf %s \"${v='a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "v=selected; printf %s \"${v='a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "selected'}b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:-'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "selected'}b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "'}b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "printf %s \"${v:='a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "bad substitution: no closing `}' in 'a${u:-'\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:='a${u:-'}'}b'}\"; printf \":%s\" \"$v\"", "stdout": "selected'}b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf %s \"${v-'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "selected')b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "')b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf %s \"${v='a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf %s \"${v='a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "selected')b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:-'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "selected')b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "')b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf %s \"${v:='a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf %s \"${v:='a$(printf '}')b'}\"; printf \":%s\" \"$v\"", "stdout": "selected')b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "selected' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "' )b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v='a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:'a<( printf '", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v='a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "selected' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "selected' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "' )b'}:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:='a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "'a<( printf '' )b'}:'a<( printf '", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:='a<( printf '}' )b'}\"; printf \":%s\" \"$v\"", "stdout": "selected' )b'}:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v='${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':'<( printf a )'", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v='${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:='${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "'<( printf a )':'<( printf a )'", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:='${u:-<( printf a )}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v='${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':''''", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v='${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:='${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "'''':''''", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:='${u:-'$x'}'}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v='a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:'a}b'z", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v='a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+'a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:='a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "'a}b'z:'a}b'z", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:='a}b'${u:-z}}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v-<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v-<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v+<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v+<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v=<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):<(printf '<( printf a )')", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v=<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:-<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:+<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": ":", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:+<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):selected", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:=<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "<(printf '<( printf a )'):<(printf '<( printf a )')", "stderr": "", "status": 0},
  {"source": "v=selected; printf %s \"${v:=<(printf '<( printf a )')}\"; printf \":%s\" \"$v\"", "stdout": "selected:selected", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-'a$(printf effect >&2; printf '}')b'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-'a$(printf effect >&2; printf '}')b'}\"; printf :done", "stdout": "beforeselected')b'}:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-'a$(printf effect >&2\nprintf '}')b'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-'a$(printf effect >&2\nprintf '}')b'}\"; printf :done", "stdout": "beforeselected')b'}:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-'a$(printf effect >&2; printf good; printf '}')b'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-'a$(printf effect >&2; printf good; printf '}')b'}\"; printf :done", "stdout": "beforeselected')b'}:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-'a$(printf effect >&2\nprintf good\nprintf '}')b'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-'a$(printf effect >&2\nprintf good\nprintf '}')b'}\"; printf :done", "stdout": "beforeselected')b'}:done", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`quoted operand lexical extent ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    if (fixture.status === 2) { assert.throws(() => new DurableExecution(fixture.source, { fs, commands }), SyntaxError); return; }
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let steps = 0; steps < 600 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const body of ["'X${u:-'}'}tail'", "'X$(record forbidden; printf '}')tail'"]) for (const bytes of [false, true]) test(`selected lexical failures retain their decision through signals, bytes=${bytes}, body=${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const text = `record before; trap 'v=selected; record signal' USR1; printf %s "\${v:-${body}}"; record after`;
  const source = bytes ? Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte)) : text;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-bad-substitution') {
        assert.deepEqual(calls, ['before']);
        const forged = JSON.parse(execution.snapshot()); forged.frames.at(-1).source = 'unowned operand';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        const previous = JSON.parse(execution.snapshot()); previous.version = 309;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(execution.result.exitCode, 1); assert.deepEqual(calls, ['before', 'signal']);
    assert.equal(execution.result.stdout.length, 0);
    if (bytes && body.includes('${')) assert.ok(execution.result.stderr.includes(255));
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
