import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes; tests never start native processes.
const fixtures = [
  {
    "source": "wait; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "wait -n; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<127>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "value=parent; { value=child; exit 7; } & child=$!; wait \"$child\"; printf \"<%s><%s>\\n\" \"$?\" \"$value\"",
    "stdout": "<7><parent>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 3; } & first=$!; { exit 7; } & second=$!; wait \"$first\" \"$second\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "value=parent; value=child : & child=$!; wait \"$child\"; printf \"<%s><%s>\\n\" \"$?\" \"$value\"",
    "stdout": "<0><parent>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": && { exit 7; } & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "! true & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "! false & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": && ! true & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": && ! false & child=$!; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf hello | { IFS= read -r value & child=$!; wait \"$child\"; printf \"<%s><%s>\\n\" \"$?\" \"${value-unset}\"; }",
    "stdout": "<1><unset>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ read value; printf \"<%s><%s>\\n\" \"$?\" \"$value\"; } <<<\"hello\" & wait",
    "stdout": "<0><hello>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; (printf \"<%s>\\n\" \"${!:+set}\"); wait \"$child\"",
    "stdout": "<set>\n",
    "stderr": "",
    "status": 7
  },
  {
    "source": "printf \"<%s><%s>\\n\" \"${!-unset}\" \"${!:-unset}\"",
    "stdout": "<unset><unset>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": & child=$!; printf \"<%s><%s>\\n\" \"${!:+set}\" \"${!+set}\"; wait",
    "stdout": "<set><set>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; ! { false; printf survived; } & wait \"$!\"; printf done",
    "stdout": "surviveddone",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -e; : && ! { false; printf survived; } & wait \"$!\"; printf done",
    "stdout": "survived",
    "stderr": "",
    "status": 1
  },
  {
    "source": "f(){ local x=parent; { local x=child; printf \"<%s>\\n\" \"$x\"; } & wait; printf \"<%s>\\n\" \"$x\"; }; f",
    "stdout": "<child>\n<parent>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ { return 7; } & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ trap \"printf child\" EXIT; exit 7; } & wait \"$!\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "child<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ printf x & }; declare -f f",
    "stdout": "f () \n{ \n    printf x &\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ! { exit 7; } & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ! (exit 7) & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ! true | false & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<1>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ! { return 7; } & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ ! false & wait \"$!\"; printf \"<%s>\\n\" \"$?\"; }; f",
    "stdout": "<1>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local x=inner; trap 'printf \"<%s>\\n\" \"${x-unset}\"' EXIT; }; f & wait",
    "stdout": "<inner>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local x=inner; trap 'printf \"<%s>\\n\" \"${x-unset}\"' EXIT; }; : && f & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local x=inner; trap 'printf \"<%s>\\n\" \"${x-unset}\"' EXIT; }; f && : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ x=child; trap 'printf trap' EXIT; }; x=parent; f && printf '<%s>\\n' \"$x\" & wait",
    "stdout": "<child>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ x=child; trap 'printf trap' EXIT; }; x=parent; { f; printf '<%s>\\n' \"$x\"; } & wait",
    "stdout": "<child>\ntrap",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ trap 'printf trap' EXIT; }; f && : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf parent' EXIT; : && { trap 'printf child' EXIT; :; } & wait",
    "stdout": "parent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf parent' EXIT; { trap 'printf child' EXIT; :; } & wait",
    "stdout": "childparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local x=inner; trap 'printf \"<%s>\\n\" \"${x-unset}\"' EXIT; }; { :; f; } & wait",
    "stdout": "<unset>\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of fixtures) test('background list and wait: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([
      { name: 'true', execute: () => ({ exitCode: 0 }) },
      { name: 'false', execute: () => ({ exitCode: 1 }) },
      { name: 'printf', execute: async context => {
        const format = context.args[0]!;
        assert.ok(['<%s>\\n', '<%s><%s>\\n', 'hello', 'survived', 'done', 'child', 'trap', 'parent'].includes(format));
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
