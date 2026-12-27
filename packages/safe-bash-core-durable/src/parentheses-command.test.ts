import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "((printf one); printf two)",
    "stdout": "onetwo",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one) ); printf after",
    "stdout": "oneafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one)\n); printf after",
    "stdout": "oneafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(((printf one); printf two); printf three)",
    "stdout": "onetwothree",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one); printf two) | { read -r x; printf \"<%s>\" \"$x\"; }",
    "stdout": "<onetwo>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; ((x=inner; printf \"%s\" \"$x\"); printf tail); printf \"%s\" \"$x\"",
    "stdout": "innertailouter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ((printf one); printf two); }; f",
    "stdout": "onetwo",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"$(printf inner)\"); printf outer); printf tail",
    "stdout": "inneroutertail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" \"${x:-$(printf inner)}\"); printf outer)",
    "stdout": "innerouter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" \")\"); printf tail)",
    "stdout": ")tail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" \"\\$((text))\"); printf tail)",
    "stdout": "$((text))tail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((x=1)); printf \"%s\" \"$x\"",
    "stdout": "1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((x=(1+2))); printf \"%s\" \"$x\"",
    "stdout": "3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((x=$(printf 3))); printf \"%s\" \"$x\"",
    "stdout": "3",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" \"a\nb\"); printf tail)",
    "stdout": "a\nbtail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"[%s]\" [); printf tail)",
    "stdout": "[[]tail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"[%s]\" \"[\"); printf tail)",
    "stdout": "[[]tail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one); printf \"%s\" \"$((2+3))\")",
    "stdout": "one5",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"[%s]\" ${x:-[}); printf tail)",
    "stdout": "[[]tail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" `printf inner`); printf outer)",
    "stdout": "innerouter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s expand_aliases\nalias say=\"printf alias\"\n((say); say)",
    "stdout": "aliasalias",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s expand_aliases\nalias wrap=\"((printf inner); printf outer)\"\nwrap; printf tail",
    "stdout": "inneroutertail",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one) && printf two)",
    "stdout": "onetwo",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one) || printf bad)",
    "stdout": "one",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf one) & wait)",
    "stdout": "one",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((x=0)); ((++x)); printf \"%s\" \"$x\"",
    "stdout": "1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "((printf \"%s\" \"$((1+$(printf 2)))\"); printf tail)",
    "stdout": "3tail",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`parentheses command ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const body of ['((record first); record last)\n', '((record "$(printf inner)"); record outer)\n', '((x=1)); record "$x"\n']) {
  test(`streamed arithmetic/subshell selection restores after every byte: ${JSON.stringify(body)}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([createPrintfCommand(),
      { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode(body)); return { exitCode: 0 }; } },
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = 'source <(produce)';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    try {
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(rows, body.includes('first') ? [['first'], ['last']] : body.includes('inner') ? [['inner'], ['outer']] : [['1']]);
    } finally { await fs.destroy(); }
  });
}

for (const restore of [false, true]) test(`nested subshell fallback preserves raw source bytes, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const encode = new TextEncoder(), source = Uint8Array.from([...encode.encode("((printf '%s' '"), 255, ...encode.encode("'); printf end)")]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(execution.result.stderr.length, 0); assert.deepEqual([...execution.result.stdout], [255, ...encode.encode('end')]);
  } finally { await fs.destroy(); }
});
