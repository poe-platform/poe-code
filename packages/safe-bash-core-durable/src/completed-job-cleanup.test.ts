import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results, with the child held until the first wait.
const cases = [
  {
    "source": "set -m; finish & wait \"$!\"; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "set -m; finish & wait \"$!\"; fg %1; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "fg: job has terminated\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"; bg %1; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "bg: job has terminated\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"; :; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "set -m; finish & wait \"$!\"; wait %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"; wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\njobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\nfg %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "fg: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\nbg %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "bg: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\n:; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\nwait %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "wait: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\nwait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "set +m; finish & wait \"$!\"; fg %1; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "fg: no job control\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"; bg %1; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "bg: no job control\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"; :; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "set +m; finish & wait \"$!\"; wait %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"; wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\njobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\nfg %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "fg: no job control\njobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\nbg %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "bg: no job control\njobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\n:; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\nwait %1; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "wait: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set +m; finish & wait \"$!\"\nwait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "f(){ finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; }; f",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; f(){ finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; }; f",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "eval 'finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1'",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; eval 'finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1'",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": ". /dev/stdin <<'EOF'\nfinish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1\nEOF\n",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; . /dev/stdin <<'EOF'\nfinish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1\nEOF\n",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "( finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1 )",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; ( finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1 )",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "printf \"%s\" \"$(finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1)\"",
    "status": 0,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "set -m; printf \"%s\" \"$(finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1)\"",
    "status": 0,
    "stdout": "",
    "stderr": "jobs: %1: no such job\njobs: %1: no such job\n"
  },
  {
    "source": "{ finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; } & wait",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; { finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; } & wait",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "{ finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; } | cat",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "set -m; { finish & wait \"$!\"\njobs %1; wait \"$!\"; jobs %1; } | cat",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"; eval 'jobs %1'",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"; eval ':'; jobs %1",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"; eval ''; jobs %1",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "finish & wait \"$!\"; f(){ jobs %1; }; f",
    "status": 0,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": ""
  },
  {
    "source": "finish & wait \"$!\"; . /dev/stdin <<'EOF'\njobs %1\nEOF\n",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"; (jobs %1)",
    "status": 1,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "finish & wait \"$!\"; printf '%s' \"$(jobs %1)\"",
    "status": 0,
    "stdout": "",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'jobs %1; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'eval \"jobs %1\"; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'wait \"$!\"; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'jobs; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'wait; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  },
  {
    "source": "trap 'wait -n; jobs %1' CHLD; finish & wait \"$!\"; jobs %1",
    "status": 1,
    "stdout": "[1]+  Exit 7                  finish\n",
    "stderr": "jobs: %1: no such job\n"
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`completed job cleanup ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }, { name: 'finish', execute: async () => { calls++; await released.promise; return { exitCode: 7 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (event.kind === 'before-wait') released.resolve();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { released.resolve(); await fs.destroy(); }
});

for (const signal of ['USR1', 'EXIT'] as const) for (const handler of ['jobs %1', 'eval "jobs %1"', 'f(){ jobs %1; }; f', ' '])
  for (const restore of [false, true]) test(`trap input retires reported jobs: ${signal} ${handler}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
    let calls = 0, delivered = false, entered = false;
    const commands = new CommandRegistry([{ name: 'finish', execute: async () => { calls++; await released.promise; return { exitCode: 7 }; } }]);
    const source = `finish & wait "$!"; trap '${handler}' ${signal}` + (signal === 'USR1' ? '; :; jobs %1' : '');
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 400; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot());
        if (event.kind === 'before-wait') released.resolve();
        if (signal === 'USR1' && !delivered && event.kind === 'before-command' && state.traps.USR1) { execution.deliverSignal('USR1'); delivered = true; }
        if (event.kind === 'trap-enter') { assert.equal(state.jobs[0].listed, true); entered = true; }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.ok(entered);
      assert.equal(new TextDecoder().decode(execution.result.stdout), '');
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'jobs: %1: no such job\n'.repeat(Number(signal === 'USR1') + Number(handler !== ' ')));
      assert.equal(execution.result.exitCode, signal === 'USR1' ? 1 : 0);
    } finally { released.resolve(); await fs.destroy(); }
  });

test('live pause at the next input unit retains the listed job until resumed and preserves its numeric receipt', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'finish', execute: () => { calls++; return { exitCode: 7 }; } }]);
  const source = 'finish & wait "$!"\nwait "$!"; status=$?; jobs %1';
  const execution = new DurableExecution(source, { fs, commands });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-source-unit') { reached.resolve(); return 'pause'; }
  } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    const snapshot = JSON.parse(execution.snapshot());
    assert.equal(snapshot.jobs[0].listed, true); assert.equal(snapshot.jobs[0].notified, true);
    assert.equal(calls, 1); assert.equal(execution.result.stderr.length, 0);
    execution.resume(); await running;
    assert.equal(JSON.parse(execution.snapshot()).variables.status, '7');
    assert.equal(calls, 1); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'jobs: %1: no such job\n');
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});
