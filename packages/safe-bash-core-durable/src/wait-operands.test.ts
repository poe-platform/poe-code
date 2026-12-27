import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes. Native child IDs are normalized to the first logical child (1).
const fixtures = [
  {
    "source": "{ exit 7; } & child=$!; wait -- '1x' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<1>\n",
    "stderr": "wait: `1x': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- 'x' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: `x': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- '1 2' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<1>\n",
    "stderr": "wait: `1 2': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- '2147483648' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<1>\n",
    "stderr": "wait: `2147483648': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- '9999999999999999' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<1>\n",
    "stderr": "wait: `9999999999999999': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- '0000' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: pid 0 is not a child of this shell\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- '0 ' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: pid 0 is not a child of this shell\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- \"$child \" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- \" $child\" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: ` 3': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -- \"+$child\" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: `+3': not a pid or valid job spec\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- \"$child \" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- \" $child\" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- \"+$child\" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- \"  +$child \\t\" \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait:   +3 \\t: no such job\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- '1x' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: 1x: no such job\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- 'x' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: x: no such job\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- '2147483648' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: 2147483648: no such job\n",
    "status": 7
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n -- '-1' \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"",
    "stdout": "<7>\n",
    "stderr": "wait: -1: no such job\n",
    "status": 7
  }
];

for (const fixture of fixtures) test('wait operand parsing: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([
      { name: 'sleep', execute: () => ({ exitCode: 0 }) },
      { name: 'true', execute: () => ({ exitCode: 0 }) },
      { name: 'false', execute: () => ({ exitCode: 1 }) },
      { name: 'printf', execute: async context => {
        const format = context.args[0]!;
        assert.ok(['<%s>\\n', '<%s><%s>\\n', '<%s><%s><%s>\\n', 'hello', 'survived', 'done', 'child'].includes(format));
        const output = !format.includes('%s') ? format : context.args.slice(1).map(value => '<' + value + '>').join('') + '\n';
        await context.stdout.write(new TextEncoder().encode(output)); return { exitCode: 0 };
      } },
    ]);
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { await fs.destroy(); }
  }
});

for (const option of [[255], [195, 169], [240, 159, 152, 128]]) test('wait option diagnostics preserve the first option byte: ' + option.join(','), async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = Uint8Array.from(Buffer.concat([Buffer.from('wait -'), Buffer.from(option), Buffer.from('; record "$?"')]));
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.deepEqual(rows, [['2']]);
    assert.deepEqual(execution.result.stderr, Uint8Array.from(Buffer.concat([Buffer.from('wait: -'), Buffer.of(option[0]!), Buffer.from(': invalid option\nusage: wait [-fn] [-p var] [id ...]\n')])));
  } finally { await fs.destroy(); }
});
