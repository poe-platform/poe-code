import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "name": "local x=10; declare -g x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local x=10; declare -g x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -a x=([0]=\"5\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local x=10; declare -gi x=1+2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local x=10; declare -gi x=1+2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -a x=([0]=\"1+2\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -ai x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local x=10; declare -g x+=2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local x=10; declare -g x+=2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -a x=([0]=\"102\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local x=10; declare -gr x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local x=10; declare -gr x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -a x=([0]=\"5\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -ar x=([0]=\"old\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "local -n x=x; declare -g x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=x; declare -g x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"x\"\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"5\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "local -n x=x; declare -gi x=1+2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=x; declare -gi x=1+2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"x\"\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -ai x=([0]=\"3\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "local -n x=x; declare -g x+=2",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=x; declare -g x+=2; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"x\"\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -a x=([0]=\"old2\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "local -n x=x; declare -gr x=5",
    "source": "x=(old more); y=target; declare -n z=y; f(){ local -n x=x; declare -gr x=5; declare -p x y z; }; f; declare -p x y z",
    "stdout": "declare -n x=\"x\"\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\ndeclare -ar x=([0]=\"5\" [1]=\"more\")\ndeclare -- y=\"target\"\ndeclare -n z=\"y\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  }
];
// Recorded using Bash. Circular-reference warning repetition varies by operation.
for (const fixture of cases) test('global indexed declarations retain visible reference scope: ' + fixture.name, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxLoopIterations: 2 } });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.deepEqual(new Set(new TextDecoder().decode(execution.result.stderr).trim().split('\n')),
      new Set(fixture.stderr.trim().split('\n').map(line => line.startsWith('environment: line 1: ') ? line.slice('environment: line 1: '.length) : line)));
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});
