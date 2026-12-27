import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "operation": "x=changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; x=changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "x+=tail",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; x+=tail; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"1tail\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "read -r x <<< changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; read -r x <<< changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "for x in changed; do :; done",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; for x in changed; do :; done; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "unset -v x",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; unset -v x; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"1\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "((x++))",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; ((x++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"2\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "let \"x+=2\"",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; let \"x+=2\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"3\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "x[1]=changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; x[1]=changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"1\" [1]=\"changed\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "x=(changed more)",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; x=(changed more); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\" [1]=\"more\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "read -a x <<< \"changed more\"",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; read -a x <<< \"changed more\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\" [1]=\"more\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "mapfile -t x <<< changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; mapfile -t x <<< changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"changed\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "for array references",
    "source": "a=(); i=0; declare -n r='a[i++]'; for r in one two; do :; done; declare -p a i r",
    "stdout": "declare -a a=()\ndeclare -- i=\"0\"\ndeclare -n r=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "operation": "for substitution references",
    "source": "a=(); declare -n r='a[$(printf 1)]'; for r in one two; do :; done; declare -p a r",
    "stdout": "declare -a a=()\ndeclare -n r=\"two\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "operation": "missing scalar",
    "source": "f(){ local x=10; g(){ local -n x=x; x=changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "pending global append",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; declare -g x=5; x+=tail; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"5tail\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "pending global arithmetic",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; declare -g x=5; ((x++)); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -- x=\"6\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "pending global array",
    "source": "x=(old more); f(){ local x=10; g(){ local -n x=x; declare -ga x=(updated values); x[1]=last; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -a x=([0]=\"updated\" [1]=\"last\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "pending global readonly",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; declare -gr x=5; x=changed; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: x: readonly variable\n",
    "status": 1
  },
  {
    "operation": "pending global integer",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; declare -gi x=5; x=1+2; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "local:10\ndeclare -i x=\"3\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "substitution isolation",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; y=$(x=changed; printf \"%s\" \"$x\"); printf \"child:%s\\n\" \"$y\"; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "child:changed\nlocal:10\ndeclare -- x=\"1\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "subshell isolation",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; ( x=changed; printf \"child:%s\\n\" \"$x\"; ); }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "child:changed\nlocal:10\ndeclare -- x=\"1\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "autoexport x=changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; set -a; x=changed; set +a; declare -p x; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -n x=\"x\"\nlocal:10\ndeclare -x x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "autoexport read -r x <<< changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; set -a; read -r x <<< changed; set +a; declare -p x; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -n x=\"x\"\nlocal:10\ndeclare -x x=\"changed\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "autoexport ((x++))",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; set -a; ((x++)); set +a; declare -p x; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -n x=\"x\"\nlocal:10\ndeclare -x x=\"2\"\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  },
  {
    "operation": "autoexport mapfile -t x <<< changed",
    "source": "x=1; f(){ local x=10; g(){ local -n x=x; set -a; mapfile -t x <<< changed; set +a; declare -p x; }; g; printf \"local:%s\\n\" \"$x\"; }; f; declare -p x",
    "stdout": "declare -n x=\"x\"\nlocal:10\ndeclare -a x=([0]=\"changed\")\n",
    "stderr": "environment: line 1: local: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\nenvironment: line 1: warning: x: circular name reference\n",
    "status": 0
  }
];
// Recorded using Bash. Circular-reference warning repetition varies by operation.
for (const fixture of cases) test('self-referencing local writes preserve outer locals: ' + fixture.operation, async () => {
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
