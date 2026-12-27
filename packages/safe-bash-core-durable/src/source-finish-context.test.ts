import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results omit invocation-specific diagnostic prefixes.
// Unit tests do not invoke a reference shell.
const cases = [
  {
    "body": "",
    "name": "top, RETURN=False, return 7",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:root:outer:;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "body": "",
    "name": "top, RETURN=False, exit 8",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "S:0:root:outer:;E:8:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "top, RETURN=False, :",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:root:outer:;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "top, RETURN=True, return 7",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:inner:temp:;R:0:inner:temp:;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "body": "",
    "name": "top, RETURN=True, exit 8",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "S:0:inner:temp:;E:8:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "top, RETURN=True, :",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:inner:temp:;R:0:inner:temp:;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=False, return 7",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:arg:outer:f;F:7:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=False, exit 8",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "S:0:arg:outer:f;E:8:arg:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=False, :",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:arg:outer:f;A:0:arg:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=True, return 7",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:inner:temp:f;R:0:inner:temp:f;F:7:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=True, exit 8",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "S:0:inner:temp:f;E:8:inner:temp;",
    "stderr": ""
  },
  {
    "body": "",
    "name": "function, RETURN=True, :",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'printf \"R:%s:%s:%s:%s;\" \"$?\" \"$1\" \"$x\" \"${FUNCNAME[*]}\"' RETURN; x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "S:0:inner:temp:f;R:0:inner:temp:f;A:0:arg:outer;R:0:arg:outer:f;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty top, RETURN=False, return 7",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty top, RETURN=False, exit 8",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty top, RETURN=False, :",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT;  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty top, RETURN=True, return 7",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyS:0:inner:temp;R:0:inner:temp;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": "return: can only `return' from a function or sourced script\n"
  },
  {
    "name": "nonempty top, RETURN=True, exit 8",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "bodyS:0:inner:temp;E:8:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty top, RETURN=True, :",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyS:0:inner:temp;R:0:inner:temp;A:0:root:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=False, return 7",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:arg:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=False, exit 8",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:arg:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=False, :",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() {  x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyA:0:arg:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=True, return 7",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyS:0:inner:temp;R:1:inner:temp;F:7:root:outerE:0:root:outer;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=True, exit 8",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 8,
    "stdout": "bodyS:0:inner:temp;E:8:inner:temp;",
    "stderr": ""
  },
  {
    "name": "nonempty function, RETURN=True, :",
    "body": "printf body",
    "source": "set -- root; x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; trap 'printf \"E:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' EXIT; f() { trap 'n=$((n+1)); ((n==1)) && kill -USR1 $$; printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; x=temp source /script inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s:%s:%s' \"$?\" \"$1\" \"$x\"",
    "status": 0,
    "stdout": "bodyS:0:inner:temp;R:0:inner:temp;A:0:arg:outer;R:1:arg:outer;F:0:root:outerE:0:root:outer;",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`source finish context: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let step = 0; step < 4000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const mode of ['return', 'exit'] as const) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`source ${mode} cleanup survives recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'path', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('/script')); return { exitCode: 0 }; } },
    { name: 'record', async execute(context) { rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join(':')+'\n')); return { exitCode: 0 }; } },
  ]);
  const body = `trap 'record returning "$?" "$1" "$v"' RETURN; v=temp source "$(kill -USR1 $$; path)" inner ${mode === 'exit' ? '>&2' : ''}; record bad`;
  const source = `set -- root; v=outer; trap 'record signal "$1" "$v"; ${mode} ${mode === 'exit' ? 8 : 7}' USR1; trap 'record host' USR2; trap 'record exit "$?" "$1" "$v"' EXIT; ${mode === 'return' ? `f() { ${body}; }; f arg; record final "$?" "$1" "$v"` : body}`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/script', new Uint8Array());
    let reached = false;
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unwind' && event.action === mode && (mode === 'exit' || event.frame === 'script' && !JSON.parse(execution.snapshot()).frames.some((frame: { kind: string }) => frame.kind === 'source'))) { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.equal(execution.files.size, 0);
    assert.deepEqual(rows, [['signal', 'inner', 'temp']]);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot), unwind = saved.frames.at(-1);
    assert.equal(unwind.action, mode);
    if (mode === 'exit') {
      assert.equal(unwind.sourceExit, true); assert.equal(unwind.target, -1);
      for (const sourceExit of [false, null, 1, 'true']) {
        const invalid = JSON.parse(snapshot); invalid.frames.at(-1).sourceExit = sourceExit;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
      }
    } else {
      const caller = saved.frames[unwind.target]; assert.equal(caller.kind, 'call');
      assert.equal(caller.locals.v.value, 'outer'); assert.equal(saved.variables.v, 'temp');
      assert.deepEqual(saved.positional, ['inner']);
      const invalid = JSON.parse(snapshot); invalid.frames.at(-1).sourceExit = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('source cleanup cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, [['signal', 'inner', 'temp']]);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : mode === 'exit' ? 8 : action === 'TERM' ? 143 : 0);
    const remaining = action === 'KILL' ? [] : action === 'TERM' && mode === 'return' ? [['exit', '143', 'inner', 'temp']]
      : mode === 'return' ? [['returning', '0', 'inner', 'temp'], ['final', '7', 'root', 'outer'], ['exit', '0', 'root', 'outer']] : [['exit', '8', 'root', 'outer']];
    assert.deepEqual(rows, [['signal', 'inner', 'temp'], ...action === 'host' && mode === 'return' ? [['host']] : [], ...remaining]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), mode === 'return' ? '' : 'signal:inner:temp\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), (mode === 'return' ? rows : remaining).map(row => row.join(':')+'\n').join(''));
  } finally { await fs.destroy(); }
});
