import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash stdin results; diagnostics omit the reference shell's location prefix.
// Scoped handlers omit Bash's internal trap_list warning, which prints a process address.
const cases = [
  {
    "source": "trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n -p inner; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n -p outer; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n -p outer; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n -p outer; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n -p outer; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n -p inner; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n -p outer; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n -p inner; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n -p inner; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'wait -n -p inner; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n \"$!\"; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=127\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap ': | :; wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap '( : ); wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'value=$( : ); wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=7\nouter=7\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap ': & wait; wait \"$!\"; printf \"inner=%s\\n\" \"$?\"' CHLD; finish & wait -n; printf \"outer=%s\\n\" \"$?\"",
    "stdout": "inner=0\nouter=7\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`wait child handler ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'finish', execute: async () => { calls++; await released.promise; return { exitCode: 7 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-wait' && !event.task) released.resolve();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { released.resolve(); await fs.destroy(); }
});

for (const interrupt of [false, true]) test(`selected wait completion survives CHLD and later interruption=${interrupt}`, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'finish', execute: async () => { await released.promise; return { exitCode: 7 }; } },
  ]);
  const source = 'trap : CHLD; trap : USR1; finish & wait -n -p child; printf "%s\\n" "$?"';
  let execution = new DurableExecution(source, { fs, commands }), checked = false, sent = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-wait') released.resolve();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const index = saved.frames.findIndex(frame => frame.kind === 'wait' && frame.completed !== undefined);
      if (index >= 0) {
        checked = true;
        for (const completed of [null, 1, '', '0', '999999']) {
          const invalid = structuredClone(saved); Object.assign(invalid.frames[index]!, { completed });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
        }
      }
      if (interrupt && checked && !sent && event.kind === 'trap-leave' && event.signal === 'CHLD') {
        execution.deliverSignal('USR1'); sent = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true); assert.equal(sent, interrupt);
    assert.equal(new TextDecoder().decode(execution.result.stdout), interrupt ? '138\n' : '7\n');
  } finally { released.resolve(); await fs.destroy(); }
});
