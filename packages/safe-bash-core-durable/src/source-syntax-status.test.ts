import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash RETURN status, PIPESTATUS, and final source status.
const cases = [
  { body: "printf 'unfinished", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "printf $'unfinished", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "printf ${x", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "printf $(echo", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "printf `echo", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "printf <(echo", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "printf $((1+", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "printf ${x[", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "[[ a", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "[[ a ==", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "for ((i=0;i<2", stdout: "R:2:0;F:2:2", diagnostic: true },
  { body: "for x", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "case x in", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "printf >", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "printf <<", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "printf @(foo", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "then", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "f()", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: "()", stdout: "R:257:257;F:2:2", diagnostic: true },
  { body: ')', stdout: 'R:257:257;F:2:2', diagnostic: true },
  { body: 'printf before\n)\n', stdout: 'beforeR:257:257;F:2:2', diagnostic: true },
  { body: 'printf "unfinished', stdout: 'R:2:0;F:2:2', diagnostic: true },
  { body: 'if :; then', stdout: 'R:257:257;F:2:2', diagnostic: true },
  { body: '((1+))', stdout: 'R:1:1;F:1:1', diagnostic: true },
  { body: '((0))', stdout: 'R:1:1;F:1:1', diagnostic: false },
  { body: 'return bad', stdout: 'R:0:0;F:2:2', diagnostic: true },
  { body: 'eval ")"', stdout: 'R:2:2;F:2:2', diagnostic: true },
];

for (const fixture of cases) for (const stream of [false, true]) for (const restore of [false, true]) test(`source syntax status: ${JSON.stringify(fixture.body)}, stream=${stream}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `trap 'printf "R:%s:%s;" "$?" "\${PIPESTATUS[*]}"' RETURN; source ${stream ? '/dev/stdin <<< ' + "'" + fixture.body.replaceAll("'", "'\\''") + "'" : '/script'}; printf 'F:%s:%s' "$?" "\${PIPESTATUS[*]}"`;
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(source, { fs, commands });
    if (!restore) await execution.run();
    else for (let step = 0; step < 3000 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

// Caller, negation, handler return and child-process status comparisons.
const contexts = [
  {
    "body": ")",
    "source": "source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:0:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;F:0:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "f() { trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;R:2:2;F:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'return' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'return 7' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": ")",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ((0)); source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:257:257;F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:0:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:2:0;F:0:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "f() { trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:2:0;R:2:2;F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'return' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'return 7' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf \"unfinished",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ((0)); source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "R:1:1;F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeF:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeF:0:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ! source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;F:0:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "f() { trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; source /script; }; f; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;R:2:2;F:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; (source /script); printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeF:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'return' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeF:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'return 7' RETURN; source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeF:2:2;",
    "diagnostic": true
  },
  {
    "body": "printf before\n)\n",
    "source": "trap 'printf \"R:%s:%s;\" \"$?\" \"${PIPESTATUS[*]}\"' RETURN; ((0)); source /script; printf 'F:%s:%s;' \"$?\" \"${PIPESTATUS[*]}\"",
    "status": 0,
    "stdout": "beforeR:257:257;F:2:2;",
    "diagnostic": true
  }
];

for (const fixture of contexts) for (const restore of [false, true]) test(`source syntax context: ${JSON.stringify(fixture.body)}, ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length > 0, fixture.diagnostic);
  } finally { await fs.destroy(); }
});

for (const boundary of ['source-leave', 'trap-enter'] as const) for (const later of [false, true]) for (const action of ['resume', 'host', 'KILL', 'STOP', 'abort'] as const) test(`source syntax recovery: ${boundary}, later=${later}, ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'record host' USR1; trap 'record returning "$?" "\${PIPESTATUS[*]}"' RETURN; source /script; record final "$?" "\${PIPESTATUS[*]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(later ? 'record body\n)\n' : ')'));
    let reached = false;
    for (let count = 0; count < 400; count++) {
      const event = await execution.step();
      if (event.kind === boundary && (event.kind !== 'trap-enter' || event.signal === 'RETURN')) { reached = true; break; }
    }
    assert.ok(reached); assert.deepEqual(rows, later ? [['body']] : []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const index = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'source');
    assert.equal(saved.status, 257);
    assert.deepEqual(saved.frames[index].returning, { status: 2, prior: 257, handled: boundary === 'trap-enter' });
    for (const field of ['status', 'prior', 'phase'] as const) {
      const invalid = JSON.parse(snapshot);
      if (field === 'status') invalid.status = 258;
      else if (field === 'prior') invalid.frames[index].returning.prior = 258;
      else invalid.frames[index].phase = 'start';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('source syntax recovery cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, later ? [['body']] : []);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR1');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : 0);
    assert.deepEqual(rows.filter(row => row[0] !== 'host'), [...later ? [['body']] : [], ...action === 'KILL' ? [] : [['returning', '257', '257'], ['final', '2', '2']]]);
    assert.equal(rows.filter(row => row[0] === 'host').length, Number(action === 'host'));
    assert.ok(execution.result.stderr.length > 0);
    const invalid = JSON.parse(execution.snapshot()); invalid.status = 257;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});
