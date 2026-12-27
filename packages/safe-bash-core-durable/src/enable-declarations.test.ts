import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; tests execute only the durable core.
const cases = [
  {
    "source": "shopt -s nullglob; enable -n declare; declare(){ printf '<%s>' \"$@\"; }; declare a[0]=missing*",
    "status": 0,
    "stdout": "<>",
    "stderr": ""
  },
  {
    "source": "shopt -s nullglob; declare(){ printf '<%s>' \"$@\"; }; declare a[{0,1}]=missing*",
    "status": 0,
    "stdout": "<>",
    "stderr": ""
  },
  {
    "source": "shopt -s nullglob; enable -n declare; declare(){ printf '<%s>' \"$@\"; }; declare a[0]=missing* a[1]=other*",
    "status": 0,
    "stdout": "<>",
    "stderr": ""
  },
  {
    "source": "shopt -s nullglob; enable -n declare; declare(){ printf '<%s>' \"$@\"; }; declare a[0]=missing* 'a[1]=kept'",
    "status": 0,
    "stdout": "<a[1]=kept>",
    "stderr": ""
  },
  {
    "source": "enable -n declare; declare(){ printf '<%s>' \"$@\"; }; declare a[{0,1}]=ok",
    "status": 0,
    "stdout": "<a[0]=ok><a[1]=ok>",
    "stderr": ""
  },
  {
    "source": "set +B; enable -n declare; declare(){ printf '<%s>' \"$@\"; }; declare a[{0,1}]=ok",
    "status": 0,
    "stdout": "<a[{0,1}]=ok>",
    "stderr": ""
  },
  {
    "source": "shopt -s nullglob; declare a[{0,1}]=missing* kept=value; printf \"<%s><%s>\" \"${a-unset}\" \"$kept\"",
    "status": 0,
    "stdout": "<unset><value>",
    "stderr": ""
  }
];

for (const entry of cases) for (const restore of [false, true]) test(`${restore ? 'restored' : 'continuous'} declaration fields: ${entry.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(entry.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(Buffer.from(execution.result.stdout).toString(), entry.stdout);
    assert.equal(Buffer.from(execution.result.stderr).toString(), entry.stderr);
  } finally { await fs.destroy(); }
});

test('empty array fields have explicit validated checkpoint metadata', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = cases[0]!.source;
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'declare') break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.deepEqual(state.frames.at(-1).emptyArrays, [1]);
    for (const indices of [undefined, [], [0], [1, 1], [2], [-1]]) {
      const changed = JSON.parse(snapshot); changed.frames.at(-1).emptyArrays = indices;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /Invalid durable shell snapshot/);
    }
  } finally { await fs.destroy(); }
});
