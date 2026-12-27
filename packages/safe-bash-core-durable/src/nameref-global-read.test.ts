import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "source": "x=global; f(){ local x=outer; g(){ local -n x=x; printf \"%s\\n\" \"$x\"; }; g; }; f",
    "stdout": "global\n",
    "stderr": "local: warning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=global; f(){ local x=outer; g(){ local -n x=x; declare -g x=changed; printf \"%s\\n\" \"$x\"; }; g; }; f",
    "stdout": "changed\n",
    "stderr": "local: warning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "f(){ local x=outer; g(){ local -n x=x; printf \"%s\\n\" \"${x-unset}\"; }; g; }; f",
    "stdout": "unset\n",
    "stderr": "local: warning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=(global more); f(){ local x=(outer); g(){ local -n x=x; printf \"<%s>\\n\" \"${x[@]}\"; }; g; }; f",
    "stdout": "<global>\n<more>\n",
    "stderr": "local: warning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "x=(global more); f(){ local x=(outer); g(){ local -n x=x; declare -ga x=(changed replacement); printf \"<%s>\\n\" \"${x[@]}\"; }; g; }; f",
    "stdout": "<changed>\n<replacement>\n",
    "stderr": "local: warning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "worker=global; f(){ local worker=(outer); g(){ local -n worker=worker; coproc worker { read -r x; }; pid=$!; printf \"inside:%s\\n\" \"${worker[0]}\"; printf \"done\\n\" >&60; wait \"$pid\"; }; g; declare -p worker; }; f; declare -p worker",
    "stdout": "inside:63\ndeclare -a worker=([0]=\"outer\")\ndeclare -a worker=([0]=\"63\" [1]=\"60\")\n",
    "stderr": "local: warning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\n",
    "status": 0
  }
];
// Recorded using Bash. Compare warning text separately from repetition count.
for (const fixture of cases) test('self-referencing local reads global bindings across restore: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.deepEqual(new Set(new TextDecoder().decode(execution.result.stderr).split('\n')), new Set(fixture.stderr.split('\n')));
  } finally { await fs.destroy(); }
});
