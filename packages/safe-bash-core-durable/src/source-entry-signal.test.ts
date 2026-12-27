import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results use the durable parser's syntax diagnostic.
// Unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "' ', args=False, RETURN=False, return 7",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=False, RETURN=False, :",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=False, RETURN=True, return 7",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=False, RETURN=True, :",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=True, RETURN=False, return 7",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=True, RETURN=False, :",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=True, RETURN=True, return 7",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "' ', args=True, RETURN=True, :",
    "body": " ",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=False, RETURN=False, return 7",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=False, RETURN=False, :",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=False, RETURN=True, return 7",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=False, RETURN=True, :",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=True, RETURN=False, return 7",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=True, RETURN=False, :",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=True, RETURN=True, return 7",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'# comment', args=True, RETURN=True, :",
    "body": "# comment",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "')', args=False, RETURN=False, return 7",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "')', args=False, RETURN=False, :",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:2:arg:outer;F:0",
    "stderr": "source: Expected command at offset 0\n"
  },
  {
    "name": "')', args=False, RETURN=True, return 7",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "')', args=True, RETURN=False, return 7",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "')', args=True, RETURN=False, :",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:2:arg:outer;F:0",
    "stderr": "source: Expected command at offset 0\n"
  },
  {
    "name": "')', args=True, RETURN=True, return 7",
    "body": ")",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=False, RETURN=False, return 7",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=False, RETURN=False, :",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;bodyA:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=False, RETURN=True, return 7",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;R:0:arg:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=False, RETURN=True, :",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" ; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:arg:temp;bodyR:0:arg:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=True, RETURN=False, return 7",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;A:7:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=True, RETURN=False, :",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() {  ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;bodyA:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=True, RETURN=True, return 7",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; return 7' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;R:0:inner:temp;A:7:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "'printf body', args=True, RETURN=True, :",
    "body": "printf body",
    "source": "x=outer; trap 'printf \"S:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"; :' USR1; f() { trap 'printf \"R:%s:%s:%s;\" \"$?\" \"$1\" \"$x\"' RETURN; ((0)); x=temp source \"$(kill -USR1 $$; printf /script)\" inner; printf 'A:%s:%s:%s;' \"$?\" \"$1\" \"$x\"; }; f arg; printf 'F:%s' \"$?\"",
    "status": 0,
    "stdout": "S:0:inner:temp;bodyR:0:inner:temp;A:0:arg:outer;R:0:arg:outer;F:0",
    "stderr": ""
  },
  {
    "name": "exit before parsing 'printf body'",
    "body": "printf body",
    "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"",
    "status": 8,
    "stdout": "handler:0:arg:temp\n",
    "stderr": ""
  },
  {
    "name": "exit before parsing ')'",
    "body": ")",
    "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"",
    "status": 8,
    "stdout": "handler:0:arg:temp\n",
    "stderr": ""
  },
  {
    "name": "exit before parsing 'printf \"unfinished'",
    "body": "printf \"unfinished",
    "source": "trap 'printf \"handler:%s:%s:%s\\n\" \"$?\" \"$1\" \"$x\"; exit 8' USR1; x=outer; f() { x=temp source \"$(kill -USR1 $$; printf /script)\"; printf 'after:%s\n' \"$?\"; }; f arg; printf 'final:%s\n' \"$?\"",
    "status": 8,
    "stdout": "handler:0:arg:temp\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`source entry signal: ${fixture.name}, restore=${restore}`, async () => {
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

for (const body of [')', 'printf "unfinished']) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`source return before parsing survives recovery: ${body}, ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0, reads = 0;
  const read = fs.read.bind(fs); fs.read = (...args) => { reads++; return read(...args); };
  const commands = new CommandRegistry([
    { name: 'path', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('/script')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -- root; v=outer; trap 'record signal "$1" "$v" "$x"; return 7' USR1; trap 'record host' USR2; f() { local x=local; v=temp source "$(kill -USR1 $$; path)" inner; record after "$?" "$1" "$v" "$x"; }; f arg; record final "$?" "$1" "$v" "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(body));
    let reached = false;
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unwind' && event.action === 'return') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.equal(reads, 2); assert.equal(execution.files.size, 0);
    assert.deepEqual(rows, [['signal', 'inner', 'temp', 'local']]);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot), target = saved.frames.at(-1).target;
    assert.equal(saved.frames[target].kind, 'source'); assert.equal(saved.frames[target].phase, 'start');
    assert.equal(saved.frames[target].source, body); assert.equal(saved.frames[target].body, null);
    for (const phase of ['read', 'enter', 'body', 'finish']) {
      const invalid = JSON.parse(snapshot); invalid.frames[target].phase = phase;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const wrongCaller = JSON.parse(snapshot); wrongCaller.frames.at(-1).target = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'call');
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(wrongCaller), { fs, commands }), /Invalid durable shell snapshot/);
    const wrongOrigin = JSON.parse(snapshot); wrongOrigin.frames.at(-1).interrupt = null;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(wrongOrigin), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('source parsing cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, [['signal', 'inner', 'temp', 'local']]);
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
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1); assert.equal(reads, 2);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, [['signal', 'inner', 'temp', 'local'], ...action === 'host' ? [['host']] : [], ...action === 'KILL' || action === 'TERM' ? [] : [['after', '7', 'arg', 'outer', 'local'], ['final', '0', 'root', 'outer', '']]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});
