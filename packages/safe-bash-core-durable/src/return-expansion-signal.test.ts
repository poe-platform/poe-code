import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash return handling with signal, local and positional markers.
const cases = [
  {
    "name": "return argument",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return local redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; g 9 >&2; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return 7 >&\"$(kill -USR1 $$; printf 2)\"; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return trap",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; trap 'printf \"return:%s:%s\\n\" \"$?\" \"$x\"' RETURN; return \"$(kill -USR1 $$; printf 7)\"; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:\nreturn:0:8\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return trap signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; trap 'kill -USR1 $$; printf \"return:%s:%s\\n\" \"$?\" \"$x\"' RETURN; return 7; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:\nreturn:0:8\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return eval",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; eval 'return \"$(kill -USR1 $$; printf 7)\"'; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "nested return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; f; }; f(){ local x=9; return \"$(kill -USR1 $$; printf 7)\"; }; g 3; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:8:1:3\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "source return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin 9 <<< 'return \"$(kill -USR1 $$; printf 7)\"'; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:9\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "source return redirect",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; x=8 source /dev/stdin 9 >&2 <<< 'return \"$(kill -USR1 $$; printf 7)\"'; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "final:0:1:old\n",
    "stderr": "handler:0:8:1:9\n"
  },
  {
    "name": "source return trap",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin 9 <<< 'trap \"printf \\\"return:%s:%s\\\\n\\\" \\\"\\$?\\\" \\\"\\$x\\\"\" RETURN; return \"$(kill -USR1 $$; printf 7)\"' ; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:9\nreturn:0:0\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "source builtin return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin 9 <<< 'builtin return \"$(kill -USR1 $$; printf 7)\"' ; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:9\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "source command return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; source /dev/stdin 9 <<< 'command return \"$(kill -USR1 $$; printf 7)\"' ; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:0:1:9\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "eval builtin return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; eval 'builtin return \"$(kill -USR1 $$; printf 7)\"'; }; g 3; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:3\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "function builtin return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; builtin return \"$(kill -USR1 $$; printf 7)\"; }; g 3; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "function command return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; command return \"$(kill -USR1 $$; printf 7)\"; }; g 3; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "RETURN handler exit",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; trap 'printf \"return:%s:%s\\n\" \"$?\" \"$x\"' RETURN; trap 'printf \"stop:%s:%s\\n\" \"$?\" \"$x\"; exit 9' USR1; return \"$(kill -USR1 $$; printf 7)\"; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 9,
    "stdout": "stop:0:8\n",
    "stderr": ""
  },
  {
    "name": "RETURN handler return",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; trap 'printf \"return:%s:%s\\n\" \"$?\" \"$x\"' RETURN; trap 'printf \"stop:%s:%s\\n\" \"$?\" \"$x\"; return 9' USR1; return \"$(kill -USR1 $$; printf 7)\"; }; g; printf 'status:%s\\n' \"$?\"; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "stop:0:8\nreturn:0:8\nstatus:9\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "RETURN handler changes local",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; trap 'printf \"return:%s:%s\\n\" \"$?\" \"$x\"' RETURN; trap 'x=9; printf \"stop:%s\\n\" \"$x\"' USR1; return \"$(kill -USR1 $$; printf 7)\"; }; g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "stop:9\nreturn:0:9\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return child signal",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; trap 'printf \"child:%s:%s:%s\\n\" \"$?\" \"$x\" \"$1\"' CHLD; g(){ local x=8; return \"$(printf 7)\"; }; g 3; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "child:7:0:old\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "return signal nested callback",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; cb(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; mapfile -t -C cb -c 1 a <<< 4; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8::0\nfinal:0:4:old\n",
    "stderr": ""
  },
  {
    "name": "function under eval",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; eval 'g 3' ; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:3\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "function under source",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; source /dev/stdin <<< 'g 3' ; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:8:1:3\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "nested function under eval",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; f(){ local x=9; return \"$(kill -USR1 $$; printf 7)\"; }; g(){ local x=8; f 3; }; eval g; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:0:9:1:3\nfinal:0:1:old\n",
    "stderr": ""
  },
  {
    "name": "function under RETURN trap",
    "source": "x=0; a=(1); set -- old; f(){ printf 'body:%s:%s\\n' \"$x\" \"$1\"; x=9; }; trap 'printf \"handler:%s:%s:%s:%s\\n\" \"$?\" \"$x\" \"${a[0]}\" \"$1\"' USR1; g(){ local x=8; return \"$(kill -USR1 $$; printf 7)\"; }; f(){ trap 'g 3' RETURN; :; }; f; printf 'final:%s:%s:%s\\n' \"$x\" \"${a[0]}\" \"$1\"",
    "status": 0,
    "stdout": "handler:7:0:1:\nfinal:0:1:old\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`return expansion signal order: ${fixture.name}, restore=${restore}`, async () => {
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



for (const returningTrap of [false, true]) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const)
  test(`return signal recovery preserves caller cleanup: trap=${returningTrap}, action=${action}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    let effects = 0;
    const commands = new CommandRegistry([
      { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
      { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `x=0; set -- old; trap 'record signal "$?" "$x" "$1"' USR1; g(){ local x=8; ${returningTrap ? 'trap \'record return "$?" "$x" "$1"\' RETURN;' : ''} return "$(kill -USR1 $$; value)"; }; g 3 >&2; record final "$?" "$x" "$1"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      let reached = false;
      for (let count = 0; count < 200; count++) {
        const event = await execution.step();
        if (event.kind === 'function-leave' && event.name === 'g') { reached = true; break; }
      }
      assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
      const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      assert.equal(saved.variables.x, '8'); assert.deepEqual(saved.positional, ['3']);
      assert.deepEqual(saved.shellSignals, ['USR1']);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
      if (action === 'host') execution.deliverSignal('USR1');
      else if (action !== 'resume') execution.deliverSignal(action);
      if (action === 'STOP') {
        assert.equal((await execution.step()).kind, 'signal');
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
        execution.deliverSignal('CONT');
      }
      let nested = false;
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (returningTrap && action !== 'host' && event.kind === 'trap-enter' && event.signal === 'USR1') {
          const invalid = JSON.parse(execution.snapshot());
          const returning = invalid.frames.find((frame: { kind: string; signal?: string }) => frame.kind === 'trap' && frame.signal === 'RETURN');
          assert.ok(returning); nested = true;
          returning.signal = 'DEBUG';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
      const interrupted = action === 'TERM' || action === 'KILL';
      assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
      assert.deepEqual(rows, interrupted ? [] : [
        ['signal', returningTrap && action !== 'host' ? '0' : '7', returningTrap || action === 'host' ? '8' : '0', returningTrap || action === 'host' ? '3' : 'old'],
        ...(returningTrap ? [['return', '0', '8', '3']] : []), ['final', '7', '0', 'old'],
      ]);
      assert.equal(nested, returningTrap && action !== 'host' && !interrupted);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    } finally { await fs.destroy(); }
  });
