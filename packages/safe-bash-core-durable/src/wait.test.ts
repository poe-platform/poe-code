import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native Bash outcomes; tests never start native processes.
const fixtures = [
  {
    "source": "wait -f; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "wait -z; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<2>\n",
    "stderr": "wait: -z: invalid option\nusage: wait [-fn] [-p var] [id ...]\n",
    "status": 0
  },
  {
    "source": "wait -p; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<2>\n",
    "stderr": "wait: -p: option requires an argument\nusage: wait [-fn] [-p var] [id ...]\n",
    "status": 0
  },
  {
    "source": "wait -p \"bad-name\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "stderr": "wait: `bad-name': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "value=old; wait -p value; printf \"<%s><%s>\\n\" \"$?\" \"${value-unset}\"",
    "stdout": "<0><unset>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "value=old; wait -np value; printf \"<%s><%s>\\n\" \"$?\" \"${value-unset}\"",
    "stdout": "<127><unset>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait \"$child\"; wait -n; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<127>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait -p value \"$child\"; status=$?; [[ $value == \"$child\" ]]; printf \"<%s><%s>\\n\" \"$status\" \"$?\"",
    "stdout": "<7><0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait -p \"value[2]\" \"$child\"; status=$?; [[ ${value[2]} == \"$child\" ]]; printf \"<%s><%s>\\n\" \"$status\" \"$?\"",
    "stdout": "<7><0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "value=old; wait -p value 999999; printf \"<%s><%s>\\n\" \"$?\" \"${value-unset}\"",
    "stdout": "<127><unset>\n",
    "stderr": "wait: pid 999999 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait 999999 \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n",
    "stderr": "wait: pid 999999 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait \"$child\" 999999; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<127>\n",
    "stderr": "wait: pid 999999 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait %1; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 3; } & first=$!; { exit 7; } & second=$!; wait %-; printf \"<%s>\\n\" \"$?\"; wait %+; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<3>\n<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait %%; printf \"<%s>\\n\" \"$?\"; wait %%; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait %1; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait -n \"$child\"; printf \"<%s>\\n\" \"$?\"; wait \"$child\"; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<7>\n<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "wait -- -1; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<1>\n",
    "stderr": "wait: `-1': not a pid or valid job spec\n",
    "status": 0
  },
  {
    "source": "wait 0; printf \"<%s>\\n\" \"$?\"",
    "stdout": "<127>\n",
    "stderr": "wait: pid 0 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "sleep  0.02 & wait '%sleep  0.02'; printf '<%s>\\n' \"$?\"; wait",
    "stdout": "<127>\n",
    "stderr": "wait: %sleep  0.02: no such job\n",
    "status": 0
  },
  {
    "source": "sleep  0.02 & wait '%sleep 0.02'; printf '<%s>\\n' \"$?\"; wait",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "sleep .02 & wait %sleep; printf '<%s>\\n' \"$?\"",
    "stdout": "<0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ sleep .02; exit 7; } & wait '%?exit 7'; printf '<%s>\\n' \"$?\"",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "sleep .02 & sleep .02 & wait %sleep; printf '<%s>\\n' \"$?\"; wait",
    "stdout": "<127>\n",
    "stderr": "wait: sleep: ambiguous job spec\n",
    "status": 0
  },
  {
    "source": "{ exit 3; } & { exit 7; } & wait %?7; printf '<%s>\\n' \"$?\"; wait",
    "stdout": "<7>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "i=0; { exit 7; } & child=$!; wait -p \"a[i++]\" \"$child\"; status=$?; [[ ${a[0]} == \"$child\" ]]; printf \"<%s><%s><%s>\\n\" \"$status\" \"$i\" \"$?\"",
    "stdout": "<7><1><0>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(one two); wait -p \"a[@]\"; printf \"<%s><%s>\\n\" \"$?\" \"${#a[@]}\"",
    "stdout": "<0><2>\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "a=(one two); { exit 7; } & wait -p \"a[@]\" \"$!\"; printf \"<%s><%s>\\n\" \"$?\" \"${#a[@]}\"",
    "stdout": "<7><2>\n",
    "stderr": "a[@]: bad array subscript\n",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait -p done \"$child\" 999999; printf \"<%s><%s>\\n\" \"$?\" \"${done-unset}\"",
    "stdout": "<127><unset>\n",
    "stderr": "wait: pid 999999 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "{ exit 7; } & child=$!; wait -p done 999999 \"$child\"; status=$?; [[ $done == \"$child\" ]]; printf \"<%s><%s>\\n\" \"$status\" \"$?\"",
    "stdout": "<7><0>\n",
    "stderr": "wait: pid 999999 is not a child of this shell\n",
    "status": 0
  },
  {
    "source": "i=0; a=(one two three); { exit 7; } & child=$!; wait -p \"a[i++]\" \"$child\"; status=$?; [[ ${a[0]} == \"$child\" && ${a[1]} == two ]]; printf \"<%s><%s><%s>\\n\" \"$status\" \"$i\" \"$?\"",
    "stdout": "<7><1><0>\n",
    "stderr": "",
    "status": 0
  }
];

for (const fixture of fixtures) test('wait options and job selection: ' + fixture.source, async () => {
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
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { await fs.destroy(); }
  }
});
