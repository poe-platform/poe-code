import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "x='(x=0,x+1)'; let result=x; declare -p result x", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\n", "stderr": "", "status": 0},
  {"source": "x='(x=0,x+1)'; ((result=x)); declare -p result x", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\n", "stderr": "", "status": 0},
  {"source": "x='(x=0,x+1)'; result=$((x)); declare -p result x", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; let result=x; declare -p result x i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; ((result=x)); declare -p result x i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; result=$((x)); declare -p result x i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "a=('(a[0]=0,a[0]+1)'); let result=a[0]; declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -a a=([0]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "a=('(a[0]=0,a[0]+1)'); ((result=a[0])); declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -a a=([0]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "a=('(a[0]=0,a[0]+1)'); result=$((a[0])); declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -a a=([0]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "x='(y=1,x=0,x+y)'; let result=x; declare -p result x y", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -- y=\"1\"\n", "stderr": "", "status": 0},
  {"source": "x='(y=1,x=0,x+y)'; ((result=x)); declare -p result x y", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -- y=\"1\"\n", "stderr": "", "status": 0},
  {"source": "x='(y=1,x=0,x+y)'; result=$((x)); declare -p result x y", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -- y=\"1\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x+1:1'; let result=x; declare -p result x i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<3?x+1:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x+1:1'; ((result=x)); declare -p result x i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<3?x+1:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x+1:1'; result=$((x)); declare -p result x i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<3?x+1:1\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; let result=x+x; declare -p result x i", "stdout": "declare -- result=\"2\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"5\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; ((result=x+x)); declare -p result x i", "stdout": "declare -- result=\"2\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"5\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?x:1'; result=$((x+x)); declare -p result x i", "stdout": "declare -- result=\"2\"\ndeclare -- x=\"i++<3?x:1\"\ndeclare -- i=\"5\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<2?y:4'; y=x; let result=x; declare -p result x y i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<2?y:4\"\ndeclare -- y=\"x\"\ndeclare -- i=\"3\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<2?y:4'; y=x; ((result=x)); declare -p result x y i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<2?y:4\"\ndeclare -- y=\"x\"\ndeclare -- i=\"3\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<2?y:4'; y=x; result=$((x)); declare -p result x y i", "stdout": "declare -- result=\"4\"\ndeclare -- x=\"i++<2?y:4\"\ndeclare -- y=\"x\"\ndeclare -- i=\"3\"\n", "stderr": "", "status": 0},
  {"source": "i=0; a=('i++<3?a[0]:7'); let result=a[0]; declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -a a=([0]=\"i++<3?a[0]:7\")\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; a=('i++<3?a[0]:7'); ((result=a[0])); declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -a a=([0]=\"i++<3?a[0]:7\")\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; a=('i++<3?a[0]:7'); result=$((a[0])); declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -a a=([0]=\"i++<3?a[0]:7\")\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "declare -A a=([slot]='(a[slot]=0,a[slot]+1)'); let result=a[slot]; declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -A a=([slot]=\"0\" )\n", "stderr": "", "status": 0},
  {"source": "declare -A a=([slot]='(a[slot]=0,a[slot]+1)'); ((result=a[slot])); declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -A a=([slot]=\"0\" )\n", "stderr": "", "status": 0},
  {"source": "declare -A a=([slot]='(a[slot]=0,a[slot]+1)'); result=$((a[slot])); declare -p result a", "stdout": "declare -- result=\"1\"\ndeclare -A a=([slot]=\"0\" )\n", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a=([slot]='i++<3?a[slot]:7'); let result=a[slot]; declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -A a=([slot]=\"i++<3?a[slot]:7\" )\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a=([slot]='i++<3?a[slot]:7'); ((result=a[slot])); declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -A a=([slot]=\"i++<3?a[slot]:7\" )\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a=([slot]='i++<3?a[slot]:7'); result=$((a[slot])); declare -p result a i", "stdout": "declare -- result=\"7\"\ndeclare -A a=([slot]=\"i++<3?a[slot]:7\" )\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "x='(x=0,x+1)'; declare -n ref=x; let result=ref; declare -p result x ref", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -n ref=\"x\"\n", "stderr": "", "status": 0},
  {"source": "x='(x=0,x+1)'; declare -n ref=x; ((result=ref)); declare -p result x ref", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -n ref=\"x\"\n", "stderr": "", "status": 0},
  {"source": "x='(x=0,x+1)'; declare -n ref=x; result=$((ref)); declare -p result x ref", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"0\"\ndeclare -n ref=\"x\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?ref:1'; declare -n ref=x; let result=ref; declare -p result x ref i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?ref:1\"\ndeclare -n ref=\"x\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?ref:1'; declare -n ref=x; ((result=ref)); declare -p result x ref i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?ref:1\"\ndeclare -n ref=\"x\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; x='i++<3?ref:1'; declare -n ref=x; result=$((ref)); declare -p result x ref i", "stdout": "declare -- result=\"1\"\ndeclare -- x=\"i++<3?ref:1\"\ndeclare -n ref=\"x\"\ndeclare -- i=\"4\"\n", "stderr": "", "status": 0},
  {"source": "i=0; a=('i++<3?a[$(key)]:7'); let result=a[0]; printf '%s:%s:%s' \"$?\" \"$result\" \"$i\"", "stdout": "0:7:4", "stderr": "", "status": 0, "invocations": 3},
  {"source": "a=('(a[0]=0,a[$(key)]+1)'); let result=a[0]; printf '%s:%s:%s' \"$?\" \"$result\" \"${a[0]}\"", "stdout": "0:1:0", "stderr": "", "status": 0, "invocations": 1}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`arithmetic variable reentry ${index}, restore=${restore}`, async () => {
  let invocations = 0;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), {
    name: 'key', execute: async context => { invocations++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 }; },
  }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
    assert.equal(invocations, 'invocations' in fixture ? fixture.invocations : 0, fixture.source);
  } finally { await fs.destroy(); }
});

for (const source of [
  'old=a; a=old; : "$((a))"',
  "i=0; x='i++,x'; : \"$((x))\"",
]) for (const restore of [false, true]) test(`nonterminating arithmetic retains its depth ceiling, restore=${restore}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxArithmeticDepth: 12 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 200; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, limits: { maxArithmeticDepth: 1000 }, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.fail('recursive arithmetic did not exhaust its saved depth limit');
    }, /Arithmetic depth limit/);
    assert.equal(execution.executionState, 'failed');
    assert.throws(() => execution.snapshot(), /Execution failed/);
  } finally { await fs.destroy(); }
});

test('repeated arithmetic variable frames retain distinct owners and cumulative limits', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "i=0; x='i++<3?x:1'; let result=x";
  try {
    const execution = new DurableExecution(source, { fs, commands, limits: { maxArithmeticDepth: 24 } });
    let checkpoint: string | undefined;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-arithmetic-assignment') continue;
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = saved.frames.at(-1)!;
      assert.equal(frame.kind, 'let');
      if (frame.evaluation!.frames.filter(entry => entry.kind === 'program' && entry.name === 'x').length >= 2) {
        checkpoint = execution.snapshot(); break;
      }
    }
    assert.ok(checkpoint, 'expected nested evaluations of x');
    for (const mutation of ['program', 'owner', 'version']) {
      const saved = JSON.parse(checkpoint) as Snapshot;
      const frame = saved.frames.at(-1)!;
      assert.equal(frame.kind, 'let');
      const owners = frame.evaluation!.frames.filter(entry => entry.kind === 'program' && entry.name === 'x');
      if (mutation === 'program') owners.at(-1)!.program = owners[0]!.program;
      else if (mutation === 'owner') Object.assign(owners.at(-1)!, { name: 'other' });
      else Object.assign(saved, { version: 239 });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
    }
    assert.throws(() => DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxArithmeticDepth: 2 } }), /snapshot/i);
    const used = (JSON.parse(checkpoint) as Snapshot).arithmeticSteps;
    const exhausted = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxArithmeticSteps: used } });
    await assert.rejects(exhausted.run(), /Arithmetic work limit/);
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxArithmeticDepth: 1000 } });
    await restored.run();
    const saved = JSON.parse(restored.snapshot()) as Snapshot;
    assert.equal(saved.variables.result, '1');
    assert.equal(saved.variables.i, '4');
    assert.equal(saved.limits.maxArithmeticDepth, 24);
  } finally { await fs.destroy(); }
});
