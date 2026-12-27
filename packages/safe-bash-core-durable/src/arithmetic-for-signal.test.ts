import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash output with markers around signal and subscript execution.
const cases = [
  {
    "name": "body signal",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=0;checks++<1;i++)); do kill -USR1 $$; printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:0:1\nbody:0:1\nfinal:1:2\n",
    "stderr": ""
  },
  {
    "name": "child signal",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=$(trap 'printf child\\\\n >&2' USR1; kill -USR1 \"$BASHPID\"; printf 1);checks++<1;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "body:1:1\nfinal:2:2\n",
    "stderr": "child\n"
  },
  {
    "name": "coalesced header signals",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; kill -USR1 $$; printf 0)];checks++<1;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nfinal:2:2\n",
    "stderr": ""
  },
  {
    "name": "handler changes condition",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"; checks=99' USR1; for ((i=a[$(kill -USR1 $$; printf 0)];checks++<1;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:99\nfinal:2:100\n",
    "stderr": ""
  },
  {
    "name": "init :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; printf 0)];checks++<2;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nbody:2:2\nfinal:3:3\n",
    "stderr": ""
  },
  {
    "name": "init continue",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; printf 0)];checks++<2;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; continue; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nbody:2:2\nfinal:3:3\n",
    "stderr": ""
  },
  {
    "name": "init break",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; printf 0)];checks++<2;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; break; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "condition :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<a[$(kill -USR1 $$; printf 0)];i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nhandler:2:2\nfinal:2:2\n",
    "stderr": ""
  },
  {
    "name": "condition continue",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<a[$(kill -USR1 $$; printf 0)];i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; continue; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nhandler:2:2\nfinal:2:2\n",
    "stderr": ""
  },
  {
    "name": "condition break",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<a[$(kill -USR1 $$; printf 0)];i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; break; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "increment :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<2;i+=a[$(kill -USR1 $$; printf 0)])); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "body:1:1\nhandler:2:2\nbody:2:2\nhandler:3:3\nfinal:3:3\n",
    "stderr": ""
  },
  {
    "name": "increment continue",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<2;i+=a[$(kill -USR1 $$; printf 0)])); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; continue; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "body:1:1\nhandler:2:2\nbody:2:2\nhandler:3:3\nfinal:3:3\n",
    "stderr": ""
  },
  {
    "name": "increment break",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<2;i+=a[$(kill -USR1 $$; printf 0)])); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; break; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "body:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "false :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; printf 0)];checks++<0;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "error-init :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=a[$(kill -USR1 $$; printf 0)]/0;checks++<2;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": "((: i=a[0]/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "error-condition :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<a[$(kill -USR1 $$; printf 0)]/0;i++)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:1:1\n",
    "stderr": "((: checks++<a[0]/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "error-increment :",
    "source": "i=0; checks=0; a=(1); trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$checks\"' USR1; for ((i=1;checks++<2;i+=a[$(kill -USR1 $$; printf 0)]/0)); do printf \"body:%s:%s\\n\" \"$i\" \"$checks\"; :; done; printf 'final:%s:%s\\n' \"$i\" \"$checks\"",
    "status": 0,
    "stdout": "body:1:1\nhandler:1:1\nfinal:1:1\n",
    "stderr": "((: i+=a[0]/0: division by 0 (error token is \"0\")\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`arithmetic for signal order: ${fixture.name}, restore=${restore}`, async () => {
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

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`arithmetic for header retains shell signal origin through recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=0; y=0; trap 'record "$x" "$y"' USR1; for ((x=$(kill -USR1 $$; index);y++<1;x++)); do record body "$x" "$y"; done; record final "$x" "$y"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'x') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.deepEqual(saved.signals, ['USR1']); assert.deepEqual(saved.shellSignals, ['USR1']);
    for (const shellSignals of [undefined, null, 'USR1', [7], ['TERM'], ['USR1', 'USR1']]) {
      const invalid = JSON.parse(snapshot); invalid.shellSignals = shellSignals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (action === 'host') execution.deliverSignal('USR1');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
      execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : [action === 'host' ? ['0', '0'] : ['7', '1'], ['body', '7', '1'], ['final', '8', '2']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
