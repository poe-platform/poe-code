import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash output with markers around signal and subscript execution.
const cases = [
  {
    "name": "x=$((a[$(kill -USR1 $$; printf 0)]=7))",
    "source": "a=(1); x=0; y=0; f(){ printf \"body:%s:%s\\n\" \"$x\" \"${a[0]}\"; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; x=$((a[$(kill -USR1 $$; printf 0)]=7)); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:0:7\nfinal:7:0:7\n",
    "stderr": ""
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7)",
    "source": "a=(1); x=0; y=0; f(){ printf \"body:%s:%s\\n\" \"$x\" \"${a[0]}\"; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; x=$(kill -USR1 $$; printf 7); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:0:1\nfinal:7:0:1\n",
    "stderr": ""
  },
  {
    "name": "x=1 y=$(kill -USR1 $$; printf 7) x=9",
    "source": "a=(1); x=0; y=0; f(){ printf \"body:%s:%s\\n\" \"$x\" \"${a[0]}\"; }; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; x=1 y=$(kill -USR1 $$; printf 7) x=9; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:9:7:1\nfinal:9:7:1\n",
    "stderr": ""
  },
  {
    "name": "a[$(kill -USR1 $$; printf 0)]=7",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; a[$(kill -USR1 $$; printf 0)]=7; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:0:0:7\nfinal:0:0:7\n",
    "stderr": ""
  },
  {
    "name": "declare -i x; x=\"a[$(kill -USR1 $$; printf 0)]+6\"",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; declare -i x; x=\"a[$(kill -USR1 $$; printf 0)]+6\"; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:0:1\nfinal:7:0:1\n",
    "stderr": ""
  },
  {
    "name": "declare -i x; x='a[$(kill -USR1 $$; printf 0)]+6'",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; declare -i x; x='a[$(kill -USR1 $$; printf 0)]+6'; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:0:1\nfinal:7:0:1\n",
    "stderr": ""
  },
  {
    "name": "declare -n ref='a[$(kill -USR1 $$; printf 0)]'; ref=7",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; declare -n ref='a[$(kill -USR1 $$; printf 0)]'; ref=7; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:0:0:7\nfinal:0:0:7\n",
    "stderr": ""
  },
  {
    "name": "a=($(kill -USR1 $$; printf 7))",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; a=($(kill -USR1 $$; printf 7)); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:0:0:7\nfinal:0:0:7\n",
    "stderr": ""
  },
  {
    "name": "a=(1 [$(kill -USR1 $$; printf 2)]=7)",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; a=(1 [$(kill -USR1 $$; printf 2)]=7); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:0:0:1\nfinal:0:0:1\n",
    "stderr": ""
  },
  {
    "name": "assignment redirection cleanup",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; x=$(kill -USR1 $$; printf 7) >&2; printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:0:1\nfinal:7:0:1\n",
    "stderr": ""
  },
  {
    "name": "readonly x; x=$(kill -USR1 $$; printf 7)",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; readonly x; x=$(kill -USR1 $$; printf 7); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 1,
    "stdout": "",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) y=$((1/0))",
    "source": "a=(1); x=0; y=0; trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; x=$(kill -USR1 $$; printf 7) y=$((1/0)); printf \"final:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"",
    "status": 1,
    "stdout": "",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "handler replacement",
    "source": "a=(1); x=0; trap 'printf \"handler:%s:%s\\n\" \"$x\" \"${a[0]}\"; a=(9)' USR1; x=$((a[$(kill -USR1 $$; printf 0)]=7)); printf \"final:%s:%s\\n\" \"$x\" \"${a[0]}\"",
    "status": 0,
    "stdout": "handler:7:7\nfinal:7:9\n",
    "stderr": ""
  },
  {
    "name": "child scope",
    "source": "x=0; trap 'printf parent\\\\n' USR1; x=$(trap 'printf child\\\\n >&2' USR1; kill -USR1 \"$BASHPID\"; printf 7); printf \"final:%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "final:7\n",
    "stderr": "child\n"
  },
  {
    "name": "automatic child handler",
    "source": "x=0; trap 'printf \"child:%s\\n\" \"$x\"' CHLD; x=$(printf 7); printf \"final:%s\\n\" \"$x\"",
    "status": 0,
    "stdout": "child:7\nfinal:7\n",
    "stderr": ""
  },
  {
    "name": "readonly EXIT handler",
    "source": "x=0; trap 'printf signal\\\\n' USR1; trap 'printf \"exit:%s:%s\\n\" \"$?\" \"$x\"' EXIT; readonly x; x=$(kill -USR1 $$; printf 7); printf wrong",
    "status": 1,
    "stdout": "signal\nexit:1:0\n",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "arithmetic EXIT handler",
    "source": "x=0; trap 'printf signal\\\\n' USR1; trap 'printf \"exit:%s:%s\\n\" \"$?\" \"$x\"' EXIT; x=$(kill -USR1 $$; printf 7) y=$((1/0)); printf wrong",
    "status": 1,
    "stdout": "signal\nexit:1:7\n",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "EXIT pending signal 0",
    "source": "trap 'printf signal\\\\n' USR1; trap 'kill -USR1 $$; printf exit\\\\n' EXIT; exit 3",
    "status": 3,
    "stdout": "signal\nexit\n",
    "stderr": ""
  },
  {
    "name": "EXIT pending signal 1",
    "source": "trap 'exit 9' USR1; trap 'printf exit\\\\n' EXIT; readonly x; x=$(kill -USR1 $$; printf 7)",
    "status": 9,
    "stdout": "",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "EXIT pending signal 2",
    "source": "trap 'trap - EXIT; printf signal\\\\n' USR1; trap 'printf exit\\\\n' EXIT; readonly x; x=$(kill -USR1 $$; printf 7)",
    "status": 1,
    "stdout": "signal\nexit\n",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "EXIT pending signal 3",
    "source": "trap 'printf signal\\\\n' USR1; trap '' EXIT; readonly x; x=$(kill -USR1 $$; printf 7)",
    "status": 1,
    "stdout": "",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "set -u; x=$(kill -USR1 $$; printf 7) y=$missing",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; set -u; x=$(kill -USR1 $$; printf 7) y=$missing; printf after\\\\n",
    "status": 127,
    "stdout": "signal:7:0\nexit:127:7:0\n",
    "stderr": "missing: unbound variable\n"
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) y=${missing:?need}",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; x=$(kill -USR1 $$; printf 7) y=${missing:?need}; printf after\\\\n",
    "status": 127,
    "stdout": "signal:7:0\nexit:127:7:0\n",
    "stderr": "missing: need\n"
  },
  {
    "name": "declare -i y; x=$(kill -USR1 $$; printf 7) y='1/0'",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; declare -i y; x=$(kill -USR1 $$; printf 7) y='1/0'; printf after\\\\n",
    "status": 1,
    "stdout": "signal:7:0\nexit:1:7:0\n",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "readonly y; x=$(kill -USR1 $$; printf 7) y=9",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; readonly y; x=$(kill -USR1 $$; printf 7) y=9; printf after\\\\n",
    "status": 1,
    "stdout": "signal:7:0\nexit:1:7:0\n",
    "stderr": "y: readonly variable\n"
  },
  {
    "name": "x=$(kill -USR1 $$; printf 7) a[-2]=9",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; x=$(kill -USR1 $$; printf 7) a[-2]=9; printf after\\\\n",
    "status": 1,
    "stdout": "signal:7:0\nexit:1:7:0\n",
    "stderr": "a[-2]: bad array subscript\n"
  },
  {
    "name": "EXIT override: set -u; x=$(kill -USR1 $$; printf 7) y=$missing",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"; exit 9' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; set -u; x=$(kill -USR1 $$; printf 7) y=$missing; printf after\\\\n",
    "status": 9,
    "stdout": "signal:7:0\n",
    "stderr": "missing: unbound variable\n"
  },
  {
    "name": "EXIT override: x=$(kill -USR1 $$; printf 7) y=${missing:?need}",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"; exit 9' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; x=$(kill -USR1 $$; printf 7) y=${missing:?need}; printf after\\\\n",
    "status": 9,
    "stdout": "signal:7:0\n",
    "stderr": "missing: need\n"
  },
  {
    "name": "EXIT override: declare -i y; x=$(kill -USR1 $$; printf 7) y='1/0'",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"; exit 9' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; declare -i y; x=$(kill -USR1 $$; printf 7) y='1/0'; printf after\\\\n",
    "status": 9,
    "stdout": "signal:7:0\n",
    "stderr": "1/0: division by 0 (error token is \"0\")\n"
  },
  {
    "name": "EXIT override: readonly y; x=$(kill -USR1 $$; printf 7) y=9",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"; exit 9' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; readonly y; x=$(kill -USR1 $$; printf 7) y=9; printf after\\\\n",
    "status": 9,
    "stdout": "signal:7:0\n",
    "stderr": "y: readonly variable\n"
  },
  {
    "name": "EXIT override: x=$(kill -USR1 $$; printf 7) a[-2]=9",
    "source": "x=0; y=0; a=(1); trap 'printf \"signal:%s:%s\\n\" \"$x\" \"$y\"; exit 9' USR1; trap 'printf \"exit:%s:%s:%s\\n\" \"$?\" \"$x\" \"$y\"' EXIT; x=$(kill -USR1 $$; printf 7) a[-2]=9; printf after\\\\n",
    "status": 9,
    "stdout": "signal:7:0\n",
    "stderr": "a[-2]: bad array subscript\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`assignment signal order: ${fixture.name}, restore=${restore}`, async () => {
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

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`assignment retains shell signal origin through recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=0; a=(1); trap 'record "$x" "\${a[0]}"' USR1; x=$((a[$(kill -USR1 $$; index)]=7)); record final "$x" "\${a[0]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'a') { reached = true; break; }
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
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : [action === 'host' ? ['0', '1'] : ['7', '7'], ['final', '7', '7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

test('an EXIT signal override retains the original failure status through recovery', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  const source = `readonly x; trap 'exit 9' USR1; trap ':' EXIT; x=$(kill -USR1 $$; printf 7)`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      await execution.step();
      const saved = execution.snapshot(), state = JSON.parse(saved);
      const index = state.frames.findIndex((frame: { kind: string; initialStatus?: number }) => frame.kind === 'unwind' && frame.initialStatus !== undefined);
      if (index < 0) continue;
      reached = true;
      assert.equal(state.frames[index].status, 9); assert.equal(state.frames[index].initialStatus, 1);
      for (const initialStatus of [undefined, null, -1, 0, 9, 256, '1']) {
        const invalid = JSON.parse(saved); invalid.frames[index].initialStatus = initialStatus;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
      }
      state.exitTrapFired = false;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
      execution = DurableExecution.restore(source, saved, { fs, commands });
      break;
    }
    assert.ok(reached);
    await execution.run();
    assert.equal(execution.result.exitCode, 9);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'x: readonly variable\n');
  } finally { await fs.destroy(); }
});
