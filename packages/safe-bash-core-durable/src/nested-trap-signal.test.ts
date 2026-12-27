import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash signal delivery inside active trap handlers.
const cases = [
  {
    "name": "USR2 body",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'kill -USR1 $$; printf \"outer-after:%s\\n\" \"$?\"' USR2; kill -USR2 $$; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:old\nouter-after:0\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 function return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; trap 'g 3; printf \"outer-after:%s\\n\" \"$?\"' USR2; kill -USR2 $$; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nouter-after:7\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR1 self",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; n=0; trap '((n++)); printf \"enter:%s\\n\" \"$n\"; if ((n<2)); then kill -USR1 $$; fi; printf \"leave:%s\\n\" \"$n\"' USR1; kill -USR1 $$; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "enter:1\nenter:2\nleave:2\nleave:2\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 twice",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'kill -USR1 $$; kill -USR1 $$; printf \"outer-after:%s\\n\" \"$?\"' USR2; kill -USR2 $$; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:old\nhandler:0:0:1:old\nouter-after:0\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "ERR body",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'kill -USR1 $$; printf \"error-after:%s\\n\" \"$?\"' ERR; ((0)); printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:old\nerror-after:0\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "DEBUG body",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'trap - DEBUG; kill -USR1 $$; printf \"debug-after:%s\\n\" \"$?\"' DEBUG; :; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:old\ndebug-after:0\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "CHLD body",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'kill -USR1 $$; printf \"child-after:%s\\n\" \"$?\"' CHLD; x=$(printf 7); printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:7:1:old\nchild-after:0\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 CHLD",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s\\n\" \"$?\"' CHLD; trap 'x=$(printf 7); printf \"outer-after:%s\\n\" \"$?\"' USR2; kill -USR2 $$; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "child:0\nouter-after:0\nfinal:7:1:old\n",
    "stderr": ""
  },
  {
    "name": "WINCH",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -WINCH $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; trap 'printf \"third\\n\"' WINCH; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nsecond\nthird\nfirst-b\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "TERM",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -TERM $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; trap 'printf \"third\\n\"' TERM; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nsecond\nthird\nfirst-b\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR1 USR2/:",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; :; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nfirst-b\nsecond\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR1 USR2/kill -WINCH $$",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -WINCH $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nfirst-b\nsecond\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR1 USR2/kill -USR2 $$",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -USR2 $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nsecond\nfirst-b\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 USR1/:",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; :; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR2 $$; kill -USR1 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nfirst-b\nsecond\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 USR1/kill -WINCH $$",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -WINCH $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR2 $$; kill -USR1 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nfirst-b\nsecond\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "USR2 USR1/kill -USR2 $$",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first-a\\n\"; kill -USR2 $$; printf \"first-b\\n\"' USR1; trap 'printf \"second\\n\"' USR2; : \"$(kill -USR2 $$; kill -USR1 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first-a\nsecond\nfirst-b\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "parent from substitution",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first:%s\\n\" \"$x\"; x=$(kill -TERM $$; printf 9); printf \"last:%s\\n\" \"$x\"' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; trap 'printf \"third:%s\\n\" \"$x\"' TERM; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first:0\nsecond:9\nthird:9\nlast:9\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "private child signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"first:%s\\n\" \"$x\"; x=$(trap \"printf child\" USR2; kill -USR2 \"$BASHPID\"); printf \"last:%s\\n\" \"$x\"' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; trap 'printf \"third:%s\\n\" \"$x\"' TERM; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first:0\nlast:child\nsecond:child\nfinal:child:1:old\n",
    "stderr": ""
  },
  {
    "name": "child completion",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s\\n\" \"$x\"' CHLD; trap 'printf \"first:%s\\n\" \"$x\"; x=$(printf 9); printf \"last:%s\\n\" \"$x\"' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; trap 'printf \"third:%s\\n\" \"$x\"' TERM; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first:0\nsecond:9\nchild:9\nchild:9\nlast:9\nfinal:9:1:old\n",
    "stderr": ""
  },
  {
    "name": "child completion and signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s\\n\" \"$x\"' CHLD; trap 'printf \"first:%s\\n\" \"$x\"; x=$(kill -TERM $$; printf 9); printf \"last:%s\\n\" \"$x\"' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; trap 'printf \"third:%s\\n\" \"$x\"' TERM; : \"$(kill -USR1 $$; kill -USR2 $$)\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "first:0\nsecond:9\nthird:9\nchild:9\nchild:9\nlast:9\nfinal:9:1:old\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`nested trap signal order: ${fixture.name}, restore=${restore}`, async () => {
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



for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`nested trap recovery retains pending batches: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push(String(context.args[0])); return { exitCode: 0 }; } }]);
  const source = `trap 'record first; kill -USR2 $$; record last' USR1; trap 'record second' USR2; : "$(kill -USR2 $$; kill -USR1 $$)"; record final`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'USR1') { reached = true; break; }
    }
    assert.ok(reached); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.deepEqual(saved.frames.at(-1).deferredSignals, ['USR2']);
    for (const deferredSignals of [null, [], 'USR2', [4], ['EXIT'], ['USR2', 'USR2']]) {
      const invalid = JSON.parse(snapshot); invalid.frames.at(-1).deferredSignals = deferredSignals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, action === 'KILL' ? [] : action === 'TERM' ? ['first', 'second', 'last'] : action === 'host' ? ['first', 'last', 'second', 'final'] : ['first', 'second', 'last', 'final']);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const limit of ['maxCallDepth', 'maxCommands'] as const) test(`recursive traps retain ${limit} after restore`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap 'kill -USR1 $$' USR1; kill -USR1 $$`;
  let execution = new DurableExecution(source, { fs, commands, limits: { [limit]: limit === 'maxCallDepth' ? 3 : 8 } });
  try {
    let entered = 0;
    for (let count = 0; count < 100 && entered < 2; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'USR1') entered++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(entered, 2);
    await assert.rejects(execution.run(), limit === 'maxCallDepth' ? /Call depth limit exceeded/ : /Command limit exceeded/);
  } finally { await fs.destroy(); }
});
