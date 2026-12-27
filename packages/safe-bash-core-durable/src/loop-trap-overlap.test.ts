import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "break then break",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nouter:a:7\nhandler:b:7\nouter:b:7\nfinal:0:b:7\n",
    "stderr": ""
  },
  {
    "name": "break then continue",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nhandler:b:7\nfinal:0:b:7\n",
    "stderr": ""
  },
  {
    "name": "break then break 2",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break 2; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nfinal:0:a:7\n",
    "stderr": ""
  },
  {
    "name": "break then continue 2",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue 2; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "break then exit 4",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do exit 4; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 4,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "break then return 5",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do return 5; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; break' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 5,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "continue then break",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nhandler:b:7\nfinal:0:b:7\n",
    "stderr": ""
  },
  {
    "name": "continue then continue",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nouter:a:8\nhandler:b:7\nouter:b:8\nfinal:0:b:8\n",
    "stderr": ""
  },
  {
    "name": "continue then break 2",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break 2; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "continue then continue 2",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue 2; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 0,
    "stdout": "handler:a:7\nhandler:b:7\nfinal:0:b:7\n",
    "stderr": ""
  },
  {
    "name": "continue then exit 4",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do exit 4; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 4,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "continue then return 5",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do return 5; done; printf \"outer:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s\\n\" \"$z\" \"$x\"; continue' USR1; f; printf \"final:%s:%s:%s\\n\" \"$?\" \"$z\" \"$x\"",
    "status": 5,
    "stdout": "handler:a:7\n",
    "stderr": ""
  },
  {
    "name": "break then return 5 inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do return 5; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; break' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nfinal:5:1\n",
    "stderr": ""
  },
  {
    "name": "break then break inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; break' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\ninner:a:7\nhandler:1:b:7\ninner:b:7\nouter:0:1\nhandler:2:a:7\ninner:a:7\nhandler:2:b:7\ninner:b:7\nouter:0:2\nfinal:0:2\n",
    "stderr": ""
  },
  {
    "name": "break then continue inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; break' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nhandler:1:b:7\nouter:0:1\nhandler:2:a:7\nhandler:2:b:7\nouter:0:2\nfinal:0:2\n",
    "stderr": ""
  },
  {
    "name": "break then continue 2 inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue 2; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; break' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nhandler:2:a:7\nfinal:0:2\n",
    "stderr": ""
  },
  {
    "name": "continue then return 5 inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do return 5; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; continue' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nhandler:2:a:7\nfinal:5:2\n",
    "stderr": ""
  },
  {
    "name": "continue then break inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do break; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; continue' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nhandler:1:b:7\nouter:0:1\nhandler:2:a:7\nhandler:2:b:7\nouter:0:2\nfinal:0:2\n",
    "stderr": ""
  },
  {
    "name": "continue then continue inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; continue' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\ninner:a:8\nhandler:1:b:7\ninner:b:8\nouter:0:1\nhandler:2:a:7\ninner:a:8\nhandler:2:b:7\ninner:b:8\nouter:0:2\nfinal:0:2\n",
    "stderr": ""
  },
  {
    "name": "continue then continue 2 inside caller loop",
    "source": "f(){ for z in a b; do for x in \"$(kill -USR1 $$; printf 7)\" 8; do continue 2; done; printf \"inner:%s:%s\\n\" \"$z\" \"$x\"; done; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$j\" \"$z\" \"$x\"; continue' USR1; for j in 1 2; do f; printf \"outer:%s:%s\\n\" \"$?\" \"$j\"; done; printf \"final:%s:%s\\n\" \"$?\" \"$j\"",
    "status": 0,
    "stdout": "handler:1:a:7\nhandler:1:b:7\nouter:0:1\nhandler:2:a:7\nhandler:2:b:7\nouter:0:2\nfinal:0:2\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`overlapping loop transfers: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`overlapping loop counters retain ownership on recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'record signal "$z" "$x"; break' USR1; trap 'record host "$z" "$x"' USR2; f(){ for z in a b; do for x in "$(kill -USR1 $$; value)" 8; do continue 2; done; record outer; done; }; f; record final`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 300; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot());
      if (saved.frames.some((frame: { loopFlow?: { breaks: number; continues: number } }) => frame.loopFlow?.breaks === 1 && frame.loopFlow.continues === 2)) { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, [['signal', 'a', '7']]);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const owner = saved.frames.findIndex((frame: { loopFlow?: unknown }) => frame.loopFlow !== undefined);
    for (const change of [{ breaks: 0, continues: 0 }, { breaks: -1 }, { continues: 0.5 }, { continues: saved.sequence + 1 },
      { admitted: null }, { admitted: undefined }, { script: 999 }, { target: 0 }]) {
      const invalid = JSON.parse(snapshot); Object.assign(invalid.frames[owner].loopFlow, change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('overlapping transfer cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, [['signal', 'a', '7']]); assert.equal(effects, 1);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, [['signal', 'a', '7'], ...action === 'host' ? [['host', 'a', '7']] : []]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

