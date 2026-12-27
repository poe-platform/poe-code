import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash output; source prefixes are omitted and descriptor errors use
// the filesystem diagnostic exposed by the durable core.
const cases = [
  {
    "name": "for words",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf 'body:%s\\n' \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nbody:7\nbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "case subject",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; case \"$(kill -USR1 $$; printf 7)\" in 7) x=7;; esac; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "case pattern",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; case 7 in \"$(kill -USR1 $$; printf 7)\") x=7;; esac; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "conditional true",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; [[ \"$(kill -USR1 $$; printf 7)\" = 7 ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "conditional false",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; [[ \"$(kill -USR1 $$; printf 7)\" = 8 ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:0\n",
    "stderr": ""
  },
  {
    "name": "conditional arithmetic",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "conditional short circuit",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; [[ \"$(kill -USR1 $$; printf 7)\" = 7 && 7 -eq x++ ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "group redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; { x=7; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "if redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; if :; then x=7; fi >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "for redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; for x in 7; do :; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:7\n"
  },
  {
    "name": "while redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; while ((x<1)); do ((x++)); done >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:1:1\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "case redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; case 7 in 7) x=7;; esac >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "subshell redirect parent",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; (x=7) >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "group here string",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; { read x; } <<< \"$(kill -USR1 $$; printf 7)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "conditional redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; [[ 1 = 2 ]] >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:0\n",
    "stderr": ""
  },
  {
    "name": "arithmetic redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ((x=7)) >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "time redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; TIMEFORMAT=elapsed; time { x=7; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\nelapsed\n"
  },
  {
    "name": "function definition redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; f(){ x=7; } >&\"$(kill -USR1 $$; printf 2)\"; f; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "negated conditional",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ! [[ \"$(kill -USR1 $$; printf 7)\" = 8 ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "negated arithmetic",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ! ((x=$(kill -USR1 $$; printf 0))); printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "arithmetic failed redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ((x=7)) >&\"$(kill -USR1 $$; printf 9)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:0\n",
    "stderr": "redirection: EBADF: bad file descriptor\n"
  },
  {
    "name": "group failed redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; { x=7; } >&\"$(kill -USR1 $$; printf 9)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:0\n",
    "stderr": "redirection: EBADF: bad file descriptor\n"
  },
  {
    "name": "for empty words",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; for x in $(kill -USR1 $$); do printf bad; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "for readonly variable",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; readonly x; for x in \"$(kill -USR1 $$; printf 7)\"; do printf bad; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:0\n",
    "stderr": "x: readonly variable\n"
  },
  {
    "name": "for integer value",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; declare -i x; for x in \"a[$(kill -USR1 $$; printf 0)]+7\"; do printf \"body:%s\\n\" \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for integer subscript",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; declare -i x; for x in 'a[$(kill -USR1 $$; printf 0)]+7'; do printf \"body:%s\\n\" \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for body signal",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; for x in 7 8; do kill -USR1 $$; printf \"body:%s\\n\" \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nbody:7\nhandler:0:8\nbody:8\nfinal:0:8\n",
    "stderr": ""
  },
  {
    "name": "arithmetic for redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; for ((x=0;x<1;x++)); do :; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:1\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "select words",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; select x in \"$(kill -USR1 $$; printf 7)\"; do printf \"body:%s\\n\" \"$x\"; break; done <<< 1; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:7\nbody:7\nfinal:0:7\n",
    "stderr": "1) 7\n#? "
  },
  {
    "name": "select redirect",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; select x in 7; do printf \"body:%s\\n\" \"$x\"; break; done <<< 1 >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "1) 7\n#? handler:0:7\nbody:7\n"
  },
  {
    "name": "conditional prior status",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ((0)); [[ \"$(kill -USR1 $$; printf 7)\" = 7 ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:0\n",
    "stderr": ""
  },
  {
    "name": "group prior status",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ((0)); { x=7; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "handler:0:0\n"
  },
  {
    "name": "case prior status",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; ((0)); case \"$(kill -USR1 $$; printf 7)\" in 7) x=7;; esac; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:0:0\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "for child",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"child:%s:%s\\n\" \"$?\" \"$x\"' CHLD; for x in \"$(printf 7)\"; do printf \"body:%s\\n\" \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "child:0:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "conditional child",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"child:%s:%s\\n\" \"$?\" \"$x\"' CHLD; [[ \"$(printf 7)\" -eq x++ ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "child:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "group child",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"child:%s:%s\\n\" \"$?\" \"$x\"' CHLD; { x=7; } >&\"$(printf 2)\"; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "child:0:0\n"
  },
  {
    "name": "for nested signal",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'for x in \"$(kill -USR2 $$; printf 7)\"; do printf \"body:%s\\n\" \"$x\"; done' USR1; trap 'printf \"second:%s\\n\" \"$x\"' USR2; kill -USR1 $$; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "second:7\nbody:7\nfinal:0:7\n",
    "stderr": ""
  },
  {
    "name": "conditional nested signal",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap '[[ \"$(kill -USR2 $$; printf 7)\" -eq x++ ]]; printf \"first:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"second:%s:%s\\n\" \"$?\" \"$x\"' USR2; kill -USR1 $$; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "second:1:1\nfirst:1:1\nfinal:0:1\n",
    "stderr": ""
  },
  {
    "name": "group nested signal",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap '{ x=7; } >&\"$(kill -USR2 $$; printf 2)\"' USR1; trap 'printf \"second:%s:%s\\n\" \"$?\" \"$x\"' USR2; kill -USR1 $$; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "final:0:7\n",
    "stderr": "second:0:0\n"
  },
  {
    "name": "conditional ERR",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"error:%s:%s\\n\" \"$?\" \"$x\"' ERR; [[ \"$(kill -USR1 $$; printf 7)\" -eq x++ ]]; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nerror:1:1\nfinal:1:1\n",
    "stderr": ""
  },
  {
    "name": "for handler exit",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$?\" \"$x\"' USR1; trap 'printf \"handler:%s\\n\" \"$x\"; exit 9' USR1; for x in \"$(kill -USR1 $$; printf 7)\" 8; do printf \"body:%s\\n\" \"$x\"; done; printf 'final:%s:%s\\n' \"$?\" \"$x\"",
    "status": 9,
    "stdout": "handler:7\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`compound signal order: ${fixture.name}, restore=${restore}`, async () => {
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

for (const compound of ['for', 'conditional', 'redirect'] as const) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`compound ${compound} retains pending signals at recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode(compound === 'redirect' ? '2' : '7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const command = compound === 'for' ? 'for x in "$(kill -USR1 $$; value)"; do record body "$x"; done'
    : compound === 'conditional' ? '[[ "$(kill -USR1 $$; value)" -eq x++ ]]' : '{ x=7; } >&"$(kill -USR1 $$; value)"';
  const source = `x=0; trap 'record signal "$?" "$x"' USR1; ${command}; record final "$?" "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === (compound === 'for' ? 'loop-iteration' : compound === 'conditional' ? 'before-conditional-test' : 'before-redirection')) { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.deepEqual(saved.signals, ['USR1']); assert.deepEqual(saved.shellSignals, ['USR1']);
    const owner = saved.frames.findIndex((frame: { kind: string; deferredSignals?: string[] }) => frame.kind === 'and-or' && frame.deferredSignals?.includes('USR1'));
    assert.ok(owner >= 0);
    for (const deferredSignals of [null, 'USR1', [], [7], ['UNKNOWN'], ['USR1', 'USR1']]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].deferredSignals = deferredSignals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const invalid = JSON.parse(snapshot); invalid.frames[owner].command = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('compound pause cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.equal(effects, 1); assert.deepEqual(rows, []);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR1');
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
    const expected = compound === 'for' ? [['signal', '0', action === 'host' ? '0' : '7'], ['body', '7'], ['final', '0', '7']]
      : compound === 'conditional' ? [['signal', action === 'host' ? '0' : '1', action === 'host' ? '0' : '1'], ['final', '1', '1']]
        : [['signal', '0', '0'], ['final', '0', '7']];
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : expected);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
