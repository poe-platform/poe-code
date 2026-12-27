import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "name": "missing global",
    "source": " f(){ local x=10; g(){ local -n x=x; ((x[1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([1]=\"1\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "scalar conversion",
    "source": "x=4; f(){ local x=10; g(){ local -n x=x; ((x[1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"4\" [1]=\"1\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "indexed increment",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; ((x[1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"3\" [1]=\"8\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "indexed read",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; printf \"%s\\n\" \"$((x[1]))\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "7\nlocal:10\ndeclare -a x=([0]=\"3\" [1]=\"7\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "associative read and write",
    "source": "declare -A x=([a]=4); f(){ local x=10; g(){ local -n x=x; ((x[a]+=2)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -A x=([a]=\"6\" )\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "negative subscript",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; ((x[-1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"3\" [1]=\"8\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "dynamic subscript",
    "source": "x=(3 7); i=0; f(){ local x=10; g(){ local -n x=x; ((x[i++]++)); declare -p i; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -- i=\"1\"\nlocal:10\ndeclare -a x=([0]=\"4\" [1]=\"7\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "pending global array",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; declare -ga x=(5 9); ((x[1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"5\" [1]=\"10\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "readonly global array",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; declare -gra x; ((x[1]++)); printf \"status:%s\\n\" \"$?\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "status:1\nlocal:10\ndeclare -ar x=([0]=\"3\" [1]=\"7\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: x: readonly variable\n",
    "status": 0
  },
  {
    "name": "integer global array",
    "source": "declare -ai x=(3 7); f(){ local x=10; g(){ local -n x=x; ((x[1]+=2)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -ai x=([0]=\"3\" [1]=\"9\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "isolated substitution",
    "source": "x=(3 7); f(){ local x=10; g(){ local -n x=x; y=$( ((x[1]++)); printf \"%s\" \"${x[1]}\" ); printf \"child:%s\\n\" \"$y\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "child:8\nlocal:10\ndeclare -a x=([0]=\"3\" [1]=\"7\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "recursive element expression",
    "source": "x=(3 \"x[0]+2\"); f(){ local x=10; g(){ local -n x=x; ((x[1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"3\" [1]=\"6\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "missing negative subscript",
    "source": " f(){ local x=10; g(){ local -n x=x; ((x[-1]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: x: bad array subscript\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: x[-1]: bad array subscript\nbash: line 1: declare: x: not found\n",
    "status": 1
  },
  {
    "name": "nounset missing element",
    "source": "x=(3 7); set -u; f(){ local x=10; g(){ local -n x=x; ((x[3]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"3\" [1]=\"7\" [3]=\"1\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "empty associative key",
    "source": "declare -A x=([a]=4); f(){ local x=10; g(){ local -n x=x; ((x[\"\" ]++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -A x=([\" \"]=\"1\" [a]=\"4\" )\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "assignment evaluates index once",
    "source": "x=(3 7); i=0; f(){ local x=10; g(){ local -n x=x; ((x[i++]=i+=2)); declare -p i; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -- i=\"3\"\nlocal:10\ndeclare -a x=([0]=\"3\" [1]=\"7\" [2]=\"2\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "name": "compound index evaluates once",
    "source": "x=(3 7); i=0; f(){ local x=10; g(){ local -n x=x; ((x[i++]+=i+=2)); declare -p i; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -- i=\"3\"\nlocal:10\ndeclare -a x=([0]=\"6\" [1]=\"7\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  }
];
// Recorded using Bash. Circular-reference warning repetition varies by operation.
for (const fixture of cases) test('global arithmetic reference scope: ' + fixture.name, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxLoopIterations: 2 } });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.deepEqual(new Set(new TextDecoder().decode(execution.result.stderr).trim().split('\n')),
      new Set(fixture.stderr.trim().split('\n').map(line => line.startsWith('environment: line 1: ') ? line.slice('environment: line 1: '.length)
        : line.startsWith('bash: line 1: ') ? line.slice('bash: line 1: '.length) : line)));
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('arithmetic checkpoints reject invalid saved global destinations', async () => {
  const source = 'x=(3 7); f(){ local x=10; g(){ local -n x=x; ((x[1]++)); }; g; }; f';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot: string | undefined;
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const candidate = execution.snapshot();
      const state = JSON.parse(candidate);
      if (state.frames.some((frame: { kind: string; local?: number }) => frame.kind === 'arithmetic-reference' && frame.local !== undefined)) { snapshot = candidate; break; }
    }
    assert.ok(snapshot);
    for (const local of [-1, 0, 999, '0']) {
      const state = JSON.parse(snapshot);
      state.frames.find((frame: { kind: string }) => frame.kind === 'arithmetic-reference').local = local;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }));
    }
    const state = JSON.parse(snapshot);
    delete state.frames.find((frame: { kind: string }) => frame.kind === 'arithmetic-reference').origin;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }));
    const previous = JSON.parse(snapshot);
    previous.version = 157;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }));
  } finally { await fs.destroy(); }
});
