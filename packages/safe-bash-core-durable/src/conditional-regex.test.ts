import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { DurableExecution, CommandRegistry } from './index.js';

const fixtures = [
  {"source": "[[ abc =~ b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [98]]]},
  {"source": "[[ abc =~ ^b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "[[ abc123 =~ ([a-z]+)([0-9]+) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 98, 99, 49, 50, 51], [97, 98, 99], [49, 50, 51]]]},
  {"source": "[[ ab =~ (a|ab) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 98], [97, 98]]]},
  {"source": "[[ b =~ (a)?(b) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [98], [], [98]]]},
  {"source": "[[ abc =~ a* ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97]]]},
  {"source": "[[ abc =~ \"a.*\" ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "[[ \"a.*\" =~ \"a.*\" ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 46, 42]]]},
  {"source": "pattern='(a)(b)'; [[ ab =~ $pattern ]]; record \"$?\" \"${BASH_REMATCH[@]}\"; [[ ab =~ \"$pattern\" ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 98], [97], [98]], [[49]]]},
  {"source": "[[ \"a.b\" =~ a\".\"b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 46, 98]]]},
  {"source": "[[ ab =~ a\\(b\\) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "[[ abc =~ b ]]; pattern='['; [[ abc =~ $pattern ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[50], [98]]]},
  {"source": "[[ abc =~ b ]]; pattern='('; [[ ! abc =~ $pattern ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [98]]]},
  {"source": "[[ abc =~ (a)(b) ]]; [[ x =~ y ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "[[ abc =~ a ]]; [[ yes == yes || foo =~ '[' ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97]]]},
  {"source": "[[ $'a\\nb' =~ ^a.b$ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 10, 98]]]},
  {"source": "[[ $'a\\n' =~ a$ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "p='([ab]+)\\1'; [[ abab =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 98, 97, 98], [97, 98]]]},
  {"source": "p='\\<word\\>'; [[ 'a word!' =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [119, 111, 114, 100]]]},
  {"source": "[[ \u00e9 =~ ^.$ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"; LC_ALL=C; [[ \u00e9 =~ ^.$ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"; [[ \u00e9 =~ ^(..)$ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [195, 169]], [[49]], [[48], [195, 169], [195, 169]]]},
  {"source": "[[ \u00e9 =~ [[:alpha:]] ]]; record \"$?\" \"${BASH_REMATCH[@]}\"; LC_ALL=C; [[ \u00e9 =~ [[:alpha:]] ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [195, 169]], [[49]]]},
  {"source": "BASH_REMATCH=old; f() { local BASH_REMATCH=local; [[ abc =~ (b) ]]; record \"${BASH_REMATCH[@]}\"; }; f; record \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[108, 111, 99, 97, 108]], [[98], [98]]]},
  {"source": "declare -A BASH_REMATCH=([old]=value); [[ ab =~ (a) ]]; record \"$?\" \"${BASH_REMATCH[@]}\" \"${BASH_REMATCH@a}\"", "status": 0, "rows": [[[48], [97], [97], [97]]]},
  {"source": "[[ abc =~ (b) ]]; ( [[ def =~ (e) ]]; record \"${BASH_REMATCH[@]}\" ); record \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[101], [101]], [[98], [98]]]},
  {"source": "x=$'\\xff'; p=$'\\xff'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [255]]]},
  {"source": "LC_ALL=C; x=$'\\xff'; p=$'\\xff'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [255]]]},
  {"source": "x=$'\\xff'; [[ $x =~ . ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "LC_ALL=C; x=$'\\xff'; [[ $x =~ . ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [255]]]},
  {"source": "x=$'\\xffa'; [[ $x =~ (a) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97], [97]]]},
  {"source": "LC_ALL=C; x=$'\\xffa'; [[ $x =~ (a) ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97], [97]]]},
  {"source": "x=$'\\xff'; p=$'[\\xff]'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "LC_ALL=C; x=$'\\xff'; p=$'[\\xff]'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [255]]]},
  {"source": "x=$'\\xff'; [[ $x =~ [^a] ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "LC_ALL=C; x=$'\\xff'; [[ $x =~ [^a] ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [255]]]},
  {"source": "x=$'a\\xffb'; [[ $x =~ a.*b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "LC_ALL=C; x=$'a\\xffb'; [[ $x =~ a.*b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 255, 98]]]},
  {"source": "x=$'a\\xffb'; p=$'a(\\xff)b'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 255, 98], [255]]]},
  {"source": "LC_ALL=C; x=$'a\\xffb'; p=$'a(\\xff)b'; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 255, 98], [255]]]},
  {"source": "p='['; [[ x =~ $p || yes ]]; record \"$?\"", "status": 0, "rows": [[[48]]]},
  {"source": "p='['; [[ x =~ $p && yes ]]; record \"$?\"", "status": 0, "rows": [[[50]]]},
  {"source": "p='['; [[ ! x =~ $p && yes ]]; record \"$?\"", "status": 0, "rows": [[[48]]]},
  {"source": "unset p; [[ ax =~ a${p:-'.'} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "unset p; [[ ax =~ a${p:='.'} ]]; record \"$?\" \"${BASH_REMATCH[@]}\" \"$p\"", "status": 0, "rows": [[[48], [97, 120], [46]]]},
  {"source": "p='.'; [[ ax =~ a${p:+'.'} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "unset p; [[ ax =~ a${p:-.} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 120]]]},
  {"source": "p='x.y'; [[ ax.y =~ a${p:1} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "[[ \u00e9 =~ . ]]; export BASH_REMATCH; [[ a =~ . ]]; record \"${BASH_REMATCH@a}\"", "status": 0, "rows": [[[97]]]},
  {"source": "declare -a BASH_REMATCH=(old); [[ x =~ y ]]; record \"${BASH_REMATCH@a}\"", "status": 0, "rows": [[[97]]]},

  {"source": "unset a b; [[ a.b =~ a${a:-${b:-'.'}}b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 46, 98]]]},
  {"source": "unset a b; [[ axb =~ a${a:-${b:-'.'}}b ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[49]]]},
  {"source": "p='(a)'; [[ a =~ ${p#x} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97], [97]]]},
  {"source": "p='A.'; [[ ax =~ ${p,,} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 120]]]},
  {"source": "p='a?'; [[ ax =~ ${p/\\?/.} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 120]]]},
  {"source": "a=('(a)' '(b)'); [[ 'a b' =~ ${a[@]} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 32, 98], [97], [98]]]},
  {"source": "a=('(a)' '(b)'); [[ '(a) (b)' =~ \"${a[@]}\" ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [40, 97, 41, 32, 40, 98, 41]]]},
  {"source": "a=('(a)' '(b)'); i=0; [[ a =~ ${a[i++]} ]]; record \"$?\" \"${BASH_REMATCH[@]}\" \"$i\"", "status": 0, "rows": [[[48], [97], [97], [49]]]},
  {"source": "declare -A a=([pattern]='(a)'); [[ a =~ ${a[pattern]} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97], [97]]]},
  {"source": "a=('(a)' '(b)'); [[ b =~ ${a[@]:1} ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [98], [98]]]},
  {"source": "set -- '(a)' '(b)'; [[ 'a b' =~ $@ ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 32, 98], [97], [98]]]},
  {"source": "set -- '(a)' '(b)'; IFS=:; [[ 'a:b' =~ $* ]]; record \"$?\" \"${BASH_REMATCH[@]}\"", "status": 0, "rows": [[[48], [97, 58, 98], [97], [98]]]},
  {"source": "set -o pipefail; p='['; [[ x =~ $p ]] | :; record \"$?\"", "status": 0, "rows": [[[50]]]},

];
for (const fixture of fixtures) test('conditional regex restores exact captures: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C.UTF-8' } });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status); assert.deepEqual(rows, fixture.rows);
  } finally { await fs.destroy(); }
});
