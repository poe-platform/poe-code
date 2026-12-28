import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "input argument top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< \"$(kill -USR1 $$; printf 'printf body')\"; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input argument function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< \"$(kill -USR1 $$; printf 'printf body')\"; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "input empty top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< \"$(kill -USR1 $$)\"; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input empty function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< \"$(kill -USR1 $$)\"; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "input comment top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< \"$(kill -USR1 $$; printf '# comment')\"; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input comment function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< \"$(kill -USR1 $$; printf '# comment')\"; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "input syntax top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< \"$(kill -USR1 $$; printf ')')\"; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input syntax function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< \"$(kill -USR1 $$; printf ')')\"; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "input command top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< 'kill -USR1 $$; printf body'; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input command function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< 'kill -USR1 $$; printf body'; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "input separate lines top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; source /dev/stdin <<< $'kill -USR1 $$\n'; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "input separate lines function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { source /dev/stdin <<< $'kill -USR1 $$\n'; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:\nafterfinal:0:\n",
    "stderr": ""
  },
  {
    "name": "return handler top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; trap 'trap - RETURN; printf returning; return 9' RETURN; source /dev/stdin <<< 'printf body'; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "bodyreturningfinal:0:\n",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "name": "return handler function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { trap 'trap - RETURN; printf returning; return 9' RETURN; source /dev/stdin <<< 'printf body'; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "bodyreturningfinal:9:\n",
    "stderr": ""
  },
  {
    "name": "return nested handler top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; trap 'trap - RETURN; printf returning; kill -USR1 $$; printf tail' RETURN; source /dev/stdin <<< 'printf body'; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "bodyreturninghandler:0:\ntailfinal:0:\n",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "name": "return nested handler function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { trap 'trap - RETURN; printf returning; kill -USR1 $$; printf tail' RETURN; source /dev/stdin <<< 'printf body'; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "bodyreturninghandler:0:\nfinal:7:\n",
    "stderr": ""
  },
  {
    "name": "return explicit top",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; trap 'trap - RETURN; printf returning; kill -USR1 $$; printf tail' RETURN; source /dev/stdin <<< 'return 3'; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "returninghandler:0:\ntailfinal:3:\n",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "name": "return explicit function",
    "source": "trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$1\"; return 7' USR1; f() { trap 'trap - RETURN; printf returning; kill -USR1 $$; printf tail' RETURN; source /dev/stdin <<< 'return 3'; printf after; }; f; printf 'final:%s:%s\\n' \"$?\" \"$1\"",
    "status": 0,
    "stdout": "returninghandler:0:\nfinal:7:\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`source input return: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let step = 0; step < 4000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const phase of ['input', 'parse', 'body'] as const) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`source ${phase} return retains caller after recovery: ${action}`, async () => {
  const completed = phase === 'body';
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('record first\nrecord bad\n')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -- root; v=outer; trap 'record signal "$1" "$v" "$x"; return 7' USR1; trap 'record host' USR2; f() { local x=local; v=temp source /dev/stdin inner <<< "$(value)"; record after "$?" "$1" "$v" "$x"; }; f arg; record final "$?" "$1" "$v" "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      if (event.kind === (phase === 'input' ? 'before-source-read' : 'before-source-unit') && rows.length === Number(completed) && JSON.parse(execution.snapshot()).frames.findLast((frame: { kind: string }) => frame.kind === 'source')?.phase === phase) { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    execution.deliverSignal('USR1'); reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unwind' && event.action === 'return') { reached = true; break; }
    }
    assert.ok(reached);
    const initial = [...completed ? [['first']] : [], ['signal', 'inner', 'temp', 'local']];
    assert.deepEqual(rows, initial);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const unwind = saved.frames.at(-1), owner = saved.frames[unwind.target];
    assert.equal(unwind.kind, 'unwind'); assert.equal(owner.kind, 'source'); assert.equal(owner.phase, phase);
    assert.equal(owner.body !== null, completed);
    const wrongCaller = JSON.parse(snapshot); wrongCaller.frames.at(-1).target = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'call');
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(wrongCaller), { fs, commands }), /Invalid durable shell snapshot/);
    const wrongOrigin = JSON.parse(snapshot); wrongOrigin.frames.at(-1).interrupt = phase === 'body' ? 'syntax' : null;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(wrongOrigin), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('source return cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, initial);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, [...initial, ...action === 'host' ? [['host']] : [], ...action === 'KILL' || action === 'TERM' ? [] : [['after', '7', 'arg', 'outer', 'local'], ['final', '0', 'root', 'outer', '']]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
