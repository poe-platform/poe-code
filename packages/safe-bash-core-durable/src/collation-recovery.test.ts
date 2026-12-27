import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash recordings; no native reference processes run in tests.
const cases = [
  {
    "name": "collating symbols, range endpoints",
    "source": "LC_ALL=C.UTF-8; for p in '[[.a.]]' '[[.a.]-c]' '[a-[.c.]]' '[[.a.]-[.c.]]' '[![.ch.]]' '[[.a.][.b.]]' '[x[.ch.]]'; do for v in a b c A - x; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "011111\n000111\n000111\n000111\n000000\n001111\n111110\n",
    "status": 0
  },
  {
    "name": "multibyte and case folding",
    "source": "LC_ALL=C.UTF-8; for locale in C C.UTF-8; do LC_ALL=$locale; for mode in -u -s; do shopt $mode nocasematch; for p in '[[.é.]]' '[[.é.]-[.ê.]]' '[[.A.]-c]' '[[.a.]]'; do for v in é É a A b B; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done; done; done",
    "stdout": "111111\n111111\n110000\n110111\n111111\n111111\n110000\n110011\n011111\n011111\n110000\n110111\n001111\n001111\n110000\n110011\n",
    "status": 0
  },
  {
    "name": "removal, replacement and case patterns",
    "source": "LC_ALL=C.UTF-8; v=abca; p='[[.a.]-[.c.]]'; printf '<%s>\\n' \"${v#$p}\" \"${v##*$p}\" \"${v%$p}\" \"${v%%$p*}\" \"${v//$p/X}\"; case a in [[.a.]]) printf yes;; *) printf no;; esac; printf '\\n'; shopt -s extglob; p='@([[.a.]]|[[.b.]])'; [[ b == $p ]]; printf '%s\\n' \"$?\"",
    "stdout": "<bca>\n<>\n<abc>\n<>\n<XXXX>\nyes\n0\n",
    "status": 0
  },
  {
    "name": "named portable collating symbols",
    "source": "LC_ALL=C.UTF-8; for p in '[[.newline.]]' '[[.hyphen.]]' '[[.left-square-bracket.]]' '[[.backslash.]]' '[[.zero.]]' '[[.DEL.]]'; do for v in $'\\n' - '[' $'\\\\' 0 $'\\x7f'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "011111\n101111\n110111\n111011\n111101\n111110\n",
    "status": 0
  },
  {
    "name": "raw bytes and invalid collation names",
    "source": "LC_ALL=C.UTF-8; v=$'\\xff'; p=$'[[.\\xff.]]'; [[ $v == $p ]]; printf '%s\\n' \"$?\"; printf '%s\\0' \"${v/$p/X}\"; for p in '[[.ch.]]' '[[..]]' '[[.a.]' '[[.ab.]-z]' '[[.a]]' '[[.a]' '[[.a.b]'; do [[ a == $p ]]; printf '%s\\n' \"$?\"; done",
    "stdout": "0\nX\u00001\n1\n1\n1\n1\n1\n1\n",
    "status": 0
  },
  {
    "name": "invalid symbol endpoints retain neighboring case folds",
    "source": "LC_ALL=C.UTF-8; shopt -s nocasematch; for p in '[a-[.xy.]]' '[!a-[.xy.]]' '[[.xy.]-z]'; do for v in a é ß ẞ; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "1100\n0011\n1111\n",
    "status": 0
  },
  {
    "name": "literal bracket syntax and incomplete-symbol fallback",
    "source": "LC_ALL=C.UTF-8; [[ ']' == [[.].]] ]]; printf '%s\\n' \"$?\"; [[ a == [[.a.]] ]]; printf '%s\\n' \"$?\"; [[ a == \"[[.a.]]\" ]]; printf '%s\\n' \"$?\"; for p in '[[.a]' '[[.a.b]'; do for v in a '[a' '[.' '[b'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "0\n0\n1\n1001\n1000\n",
    "status": 0
  }
];
for (const fixture of cases) for (const restore of [false, true]) test(`bracket collation ${fixture.name} (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 10000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

test('collating pathname symbols retain directory progress and selected operands through signals and restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['-', 'a', 'b', 'c', '.hidden']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `record [[.hyphen.]] [[.a.]-[.c.]]; record [[.period.]]hidden;
    shopt -s dotglob; record [[.period.]]hidden;
    GLOBIGNORE='[[.a.]]'; record *;
    trap 'p=b' USR1; v=a; p='[[.a.]]'; record "\${v/$p/X}"; record "\${v/$p/X}"`;
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' }), sent = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-parameter-match') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent);
    assert.deepEqual(rows, [['-', 'a', 'b', 'c'], ['[[.period.]]hidden'], ['.hidden'], ['-', '.hidden', 'b', 'c'], ['X'], ['a']]);
  } finally { await fs.destroy(); }
});

test('collating symbol parsing spends the retained pattern budget before command effects', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Pattern budget was bypassed'); } }]);
  const source = `p='[[.${'x'.repeat(300)}.]]'; [[ a == $p ]] || effect`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPatternSteps: 500 } });
  try {
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, limits: { maxPatternSteps: 100000 }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-conditional-test') break;
    }
    assert.equal(JSON.parse(execution.snapshot()).limits.maxPatternSteps, 500);
    await assert.rejects(execution.run(), /Pattern work limit/);
  } finally { await fs.destroy(); }
});
