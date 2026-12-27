import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash recordings; no native reference processes run in tests.
const cases = [
  {
    "name": "unknown names and mixed sets",
    "source": "LC_ALL=C.UTF-8; for p in '[[:unknown:]]' '[![:unknown:]]' '[a[:unknown:]b]' '[[:constructor:]]' '[![:__proto__:]]' '[[:Word:]]'; do for v in a A b 1 é '['; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "111111\n000000\n010111\n111111\n000000\n111111\n",
    "status": 0
  },
  {
    "name": "quoted names and modes",
    "source": "LC_ALL=C.UTF-8; for locale in C C.UTF-8; do LC_ALL=$locale; shopt -s nocasematch; for p in '[[:a\\lpha:]]' '[[:\\alpha:]]' '[[:alph\\a:]]' '[[:digit\\:]]' '[[:upper:]]'; do for v in a A 1 é É; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done; done",
    "stdout": "00111\n00111\n00111\n11011\n10111\n00100\n00100\n00100\n11011\n10110\n",
    "status": 0
  },
  {
    "name": "malformed delimiters and equivalence continuations",
    "source": "LC_ALL=C.UTF-8; for p in '[[:alpha]' '[[:alpha:]' '[[:alpha\\:]]' '[[:unknown:][=a=]]' '[[=a=][:unknown:]]' '[[:unknown:][[.a.]]]'; do for v in a b ':' '[' '[a' 'a]'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "010111\n111101\n001111\n011111\n011111\n111110\n",
    "status": 0
  },
  {
    "name": "replacement and case selection",
    "source": "LC_ALL=C.UTF-8; v=abc1; p='[[:unknown:]]'; printf '<%s>\\n' \"${v//$p/X}\" \"${v#$p}\"; p='[![:unknown:]]'; printf '<%s>\\n' \"${v//$p/X}\" \"${v#$p}\"; p='[[:a\\lpha:]]'; printf '<%s>\\n' \"${v//$p/X}\"; case a in [[:unknown:]]) printf wrong;; *) printf selected;; esac; printf '\\n' ",
    "stdout": "<abc1>\n<abc1>\n<XXXX>\n<bc1>\n<XXX1>\nselected\n",
    "status": 0
  },
  {
    "name": "successful entries skip quoted class tails",
    "source": "LC_ALL=C.UTF-8; for p in '[a[:alpha\\:]b]' '[[=a=][:alpha\\:]]'; do for v in a b c 'a]' 'ab]' 'bb]'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "100101\n100011\n",
    "status": 0
  },
  {
    "name": "raw-byte names and retained character modes",
    "source": "LC_ALL=C.UTF-8; v=$'\\xff'; p=$'[[:\\xfe:]]'; [[ $v == $p ]]; printf '%s\\n' \"$?\"; p=$'[![:\\xfe:]]'; [[ $v == $p ]]; printf '%s\\n' \"$?\"; printf '%s\\0' \"${v/$p/X}\"; v=é; p='[[:a\\lpha:]]'; printf '<%s>\\n' \"${v/$p/X}\"; LC_ALL=C; printf '<%s>\\n' \"${v/$p/X}\"",
    "stdout": "1\n0\nX\u0000<X>\n<é>\n",
    "status": 0
  }
];
for (const fixture of cases) for (const restore of [false, true]) test(`character class name ${fixture.name} (restore=${restore})`, async () => {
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

test('unknown classes preserve pathname options, ignored names and retained replacement operands', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['1', 'a', 'b', '.hidden']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `record [[:unknown:]]; shopt -s nullglob; record [[:unknown:]]; record [![:unknown:]];
    p='[[:a\\lpha:]]'; record $p; GLOBIGNORE='[[:unknown:]]'; record [ab];
    trap 'p="[[:digit:]]"' USR1; v=abc1; record "\${v//$p/X}"; record "\${v//$p/X}"`;
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' }), sent = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-parameter-match') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent);
    assert.deepEqual(rows, [['[[:unknown:]]'], [], ['1', 'a', 'b'], ['a', 'b'], ['a', 'b'], ['XXX1'], ['abcX']]);
  } finally { await fs.destroy(); }
});
