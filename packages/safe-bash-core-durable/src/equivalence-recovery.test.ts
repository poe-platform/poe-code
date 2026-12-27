import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash recordings; no native reference processes run in tests.
const cases = [
  {
    "name": "equivalence characters and folding",
    "source": "LC_ALL=C.UTF-8; for locale in C C.UTF-8; do LC_ALL=$locale; for mode in -u -s; do shopt $mode nocasematch; for p in '[[=a=]]' '[[=é=]]' '[[=a=]b]'; do for v in a A b é É; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done; done; done",
    "stdout": "01111\n11111\n01011\n00111\n11111\n00011\n01111\n11101\n01011\n00111\n11100\n00011\n",
    "status": 0
  },
  {
    "name": "failed equivalence probes choose bracket endpoints",
    "source": "LC_ALL=C.UTF-8; for p in '[[=a=]]x]' '[![=a=]]x]' '[b[=a=]]x]' '[[=a=]]b[cd]' '[![=a=]]b[cd]'; do for v in a b c d x ']' '[' 'ax]' 'bx]'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "111100101\n100011011\n111100100\n100010011\n111101111\n",
    "status": 0
  },
  {
    "name": "negation, literals and range operands",
    "source": "LC_ALL=C.UTF-8; for p in '[![=a=]]' '[^[=a=]]' '[![=a=]b]' '[!b[=a=]]' '[[=a=]-c]' '[a-[=c=]]' '[[=ab=]]' '[![=ab=]]'; do for v in a b c x - 'c]' '=]' '-]'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "11111111\n11111111\n11000111\n11111111\n01010111\n11111001\n11111101\n11111010\n",
    "status": 0
  },
  {
    "name": "extended groups contain dynamic bracket tails",
    "source": "LC_ALL=C.UTF-8; shopt -s extglob; for p in '@([[=a=]]x]|b)' '*([[=a=]]x])' '*[[=a=]]x]' '@([![=a=]]x]|a)' '!(a)[[=a=]]x]'; do for v in a b x ']' 'ax]' xx 'ax]x' bx; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "10000111\n11000001\n11000000\n00111111\n11000000\n",
    "status": 0
  },
  {
    "name": "replacement and removal preserve bracket decisions",
    "source": "LC_ALL=C.UTF-8; v=ax]xb; p='[[=a=]]x]'; printf '<%s>\\n' \"${v#$p}\" \"${v##*$p}\" \"${v%$p}\" \"${v%%$p*}\" \"${v/$p/X}\" \"${v//$p/X}\"; case b in [![=a=]]x]) printf selected;; *) printf wrong;; esac; printf '\\n' ",
    "stdout": "<xb>\n<b>\n<ax]xb>\n<>\n<Xxb>\n<Xxb>\nselected\n",
    "status": 0
  },
  {
    "name": "raw bytes and malformed equivalence operands",
    "source": "LC_ALL=C.UTF-8; v=$'\\xff'; p=$'[[=\\xff=]]'; [[ $v == $p ]]; printf '%s\\n' \"$?\"; printf '%s\\0' \"${v/$p/X}\"; p='[[=]=]]'; [[ ']' == $p ]]; printf '%s\\n' \"$?\"; for p in '[[=ab=]]' '[[=a]' '[[=a=]' '[![=ab=]]'; do for v in a 'a]' '=]' '[a'; do [[ $v == $p ]]; printf '%s' \"$?\"; done; printf '\\n'; done",
    "stdout": "0\nX\u00000\n1001\n0111\n1110\n1111\n",
    "status": 0
  }
];
for (const fixture of cases) for (const restore of [false, true]) test(`bracket equivalence ${fixture.name} (restore=${restore})`, async () => {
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

test('equivalence pathname decisions and replacement operands survive signals and every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/work');
  for (const name of ['a', 'b', 'x', ']', 'ax]', '.hidden']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `record [[=a=]]x]; record [![=a=]]x]; GLOBIGNORE='[[=a=]]'; record [ab];
    trap 'p=b' USR1; v='ax]xb'; p='[[=a=]]x]'; record "\${v//$p/X}"; record "\${v//$p/X}"`;
  let execution = new DurableExecution(source, { fs, commands, cwd: '/work' }), sent = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-parameter-match') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent);
    assert.deepEqual(rows, [[']', 'ax]', 'x'], ['b'], ['b'], ['Xxb'], ['ax]xX']]);
  } finally { await fs.destroy(); }
});

