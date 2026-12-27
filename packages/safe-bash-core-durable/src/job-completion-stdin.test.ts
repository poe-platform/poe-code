import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostics omit the reference shell's location prefix.
const cases = [
  {
    "source": ": & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "{ exit 7; } & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(exit 7) | : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(exit 7) | : & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": | (exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": ": | (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; : & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; (exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; { exit 7; } & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; { exit 7; } & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; (exit 7) | : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; (exit 7) | : & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; : | (exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; : | (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; : & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; (exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; { exit 7; } & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; { exit 7; } & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; (exit 7) | : & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; (exit 7) | : & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; : | (exit 7) & wait",
    "stdout": "",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; set +m; : | (exit 7) & wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "stdout": "status=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "set -m; (exit 7) & wait -n; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=7\n",
    "stderr": ""
  },
  {
    "source": "set -m; (exit 7) & wait -n -p child; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=7\n",
    "stderr": ""
  },
  {
    "source": "set -m; : & wait; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; : & wait; wait \"$!\"; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=127\n",
    "stderr": "wait: pid 3 is not a child of this shell\n"
  },
  {
    "source": "set -m; : & { wait; } 2>&1",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; : & wait 2>&1",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; : & wait 2>&-",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "(set -m; : & wait)",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; { : & wait; }",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; printf \"%s\" \"$( : & wait )\"",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; ( : & wait )",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; trap 'printf \"trap\\n\"' CHLD; : & wait",
    "status": 0,
    "stdout": "trap\n",
    "stderr": ""
  },
  {
    "source": "set -m; trap 'jobs' CHLD; : & wait",
    "status": 0,
    "stdout": "[1]+  Done                    :\n",
    "stderr": ""
  },
  {
    "source": "set -m; trap 'wait' CHLD; : & wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; trap 'set +m' CHLD; : & wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; : & wait; set +m; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; { exit 7; } & pid=$!; wait \"$pid\"; wait \"$pid\"; printf \"status=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "status=7\n",
    "stderr": ""
  },
  {
    "source": "{ set -m; { exit 7; } & wait; } 2>&1 | while read -r line; do printf \"<%s>\\n\" \"$line\"; done",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "{ set -m; { exit 7; } & wait; : & wait; } 2>&1 | read -r line",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; { exit 7; } & wait; : & wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; { exit 7; } & wait -n; : & wait -n",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -m; x=$(set -m; : & wait); printf \"<%s>\\n\" \"$x\"",
    "status": 0,
    "stdout": "<>\n",
    "stderr": ""
  },
  {
    "source": "set -m; trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; { exit 7; } & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "status": 0,
    "stdout": "inner=127\nouter=7\n",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`job completion notice ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
