import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash output with markers around signal and subscript execution.
const cases = [
  {
    "source": "declare -n c=b b=c; trap 'printf HANDLER\\\\n >&2; unset -n b; b=(9 8)' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf SUBSCRIPT\\\\n >&2; printf 0)]'; ((ref=7)); printf AFTER\\\\n >&2; declare -p b; }; f",
    "status": 0,
    "stdout": "declare -a b=([0]=\"9\" [1]=\"8\")\n",
    "stderr": "warning: b: circular name reference\nSUBSCRIPT\nwarning: b: circular name reference\nHANDLER\nAFTER\n"
  },
  {
    "source": "declare -n c=b b=c; trap 'printf HANDLER\\\\n >&2; unset -n b; b=(9 8)' USR1; f(){ local -n ref='b[$(kill -USR1 $$; printf SUBSCRIPT\\\\n >&2; printf 0)]'; ((x=ref)); printf AFTER\\\\n >&2; declare -p b; }; f",
    "status": 0,
    "stdout": "declare -a b=([0]=\"9\" [1]=\"8\")\n",
    "stderr": "warning: b: circular name reference\nwarning: b: circular name reference\nSUBSCRIPT\nHANDLER\nAFTER\n"
  },
  {
    "source": "x=0; y=0; a=(0); trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; ((x=$(kill -USR1 $$; printf 7))); printf AFTER\\\\n",
    "status": 0,
    "stdout": "handler:7:0:0\nAFTER\n",
    "stderr": ""
  },
  {
    "source": "x=0; y=0; a=(0); trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; ((x=2, y=$(kill -USR1 $$; printf 7), x+=y)); printf AFTER\\\\n",
    "status": 0,
    "stdout": "handler:9:7:0\nAFTER\n",
    "stderr": ""
  },
  {
    "source": "x=0; y=0; a=(0); trap 'printf \"handler:%s:%s:%s\\n\" \"$x\" \"$y\" \"${a[0]}\"' USR1; ((a[$(kill -USR1 $$; printf 0)]=7)); printf AFTER\\\\n",
    "status": 0,
    "stdout": "handler:0:0:7\nAFTER\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`arithmetic signal order: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`pending shell signal retains its origin through recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'index', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=0; trap 'record "$x"' USR1; ((x=$(kill -USR1 $$; index))); record final "$x"`;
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
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : [[action === 'host' ? '0' : '7'], ['final', '7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
