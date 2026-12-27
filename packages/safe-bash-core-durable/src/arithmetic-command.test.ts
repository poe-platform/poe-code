import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("arithmetic commands checkpoint mutations and preserve numeric statuses in conditions and loops", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=0; ((x++)); record "$?" "$x"; ((++x)); record "$?" "$x"; (( )); record "$?"; ! ((0)); record "$?"; ((0)) && record wrong || record chosen; if ((x==2)); then record branch; fi; while ((x<4)); do ((x++)); record "$x"; done; f() { local x=10; ((x+=2)); record "$x"; }; f; record "$x"';
  const writes: string[] = [];
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 250; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment') writes.push(event.value);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['1', '1'], ['0', '2'], ['1'], ['0'], ['chosen'], ['branch'], ['3'], ['4'], ['12'], ['4']]);
    assert.deepEqual(writes, ['1', '2', '3', '4', '12']);
  } finally { await fs.destroy(); }
});

test("arithmetic command errors return failure after earlier writes and participate in errexit", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, number, string[][]][] = [
    ['x=old; ((x=1, 2+)); record "$?" "$x"; ((1/0)) || record handled', 0, [['1', '1'], ['handled']]],
    ['set -e; trap \'record "$?" "$x"\' EXIT; x=0; ((x++)); record wrong', 1, [['1', '1']]],
    ['set -e; f() { ((1/0)); record allowed; }; if f; then record branch; fi', 0, [['allowed'], ['branch']]],
    ['trap \'((1/0)); record after\' EXIT; exit 7', 7, [['after']]],
    ['set -u; trap \'record "$?"\' EXIT; ((missing)); record wrong', 127, [['127']]],
    ['trap \'record "$?"\' EXIT; ((1+$((1/0)))); record wrong', 1, [['1']]],
  ];
  try {
    for (const [source, status, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(rows, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic command redirections happen before expression effects and diagnostics retain their descriptors", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'number', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=0; ((x=$(number))) >/missing/file; record "$?" "$x"; ((x=1,1/0)) 2>/errors; record "$?" "$x"; ((x+$(number))) >/"$x"; record "$?"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['1', '0'], ['1', '1'], ['0']]);
    assert.equal(effects, 1);
    assert.match(new TextDecoder().decode(await readFuseFile(fs, '/errors')), /division by 0/);
    assert.equal((await readFuseFile(fs, '/1')).length, 0);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("arithmetic command frames retain child isolation and dynamic sources without repeating effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=1; ((x=8)) | ((0)); record "$?" "$x"; set -o pipefail; ((0)) | ((1)); record "$?"; value=$( ((x=9)); record child; ); ( ((x=7)); ); eval "((x+=2))"; trap "((x+=3))" USR1; ((x++)); record "$x"';
  let delivered = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.value === '4' && !delivered) { execution.deliverSignal('USR1'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(delivered);
    assert.deepEqual(rows, [['1', '1'], ['1'], ['child'], ['4']]);
  } finally { await fs.destroy(); }
});

test("arithmetic commands respect admission and saved work limits before variable mutation", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '((x=1))';
  try {
    const denied = new DurableExecution(source, { commands, fs, limits: { maxCommands: 0 } });
    assert.equal((await denied.step()).kind, 'before-command');
    const restored = DurableExecution.restore(source, denied.snapshot(), { invocations: denied.invocations, commands, fs, fileOpenings: denied.fileOpenings, predicateChecks: denied.predicateChecks, directoryChecks: denied.directoryChecks, descriptorResolutions: denied.descriptorResolutions, globStats: denied.globStats, directoryOpenings: denied.directoryOpenings });
    await assert.rejects(restored.run(), /Command limit/);
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 15; count++) if ((await execution.step()).kind === 'before-arithmetic-assignment') break;
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.variables.x, undefined);
    const limited = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxArithmeticSteps: state.arithmeticSteps }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(limited.run(), /Arithmetic work limit/);
    for (const mutation of ['path', 'word', 'redirect', 'prefix']) {
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = saved.frames.at(-1)!;
      assert.equal(frame.kind, 'arithmetic');
      if (mutation === 'path') frame.path = [0];
      else if (mutation === 'word') frame.word = 1;
      else if (mutation === 'redirect') frame.redirect = true;
      else frame.prefix = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic commands retain parameter expansion and selected errors through signal handlers", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "x=9" USR1; trap \'record "$?" "$x"\' EXIT; (( ${x:=2} + $((x+=1)) )); record "$x"; ((x/0)); record "$?" "$x"; set -u; (( $missing )); record wrong';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-error') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['3'], ['1', '9'], ['127', '9']]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /division by 0/);
    assert.match(new TextDecoder().decode(execution.result.stderr), /missing: unbound variable/);
    for (const malformed of ['((1)', '((1)) record', '(("1))']) {
      assert.throws(() => new DurableExecution('record wrong; ' + malformed, { commands, fs }), SyntaxError);
    }
    const nested = '((1 + $((2))))';
    assert.throws(() => new DurableExecution(nested, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /Syntax depth/);
    const executionDepth = new DurableExecution(nested, { commands, fs, limits: { maxSyntaxDepth: 2 } });
    await executionDepth.step();
    assert.throws(() => DurableExecution.restore(nested, executionDepth.snapshot(), { invocations: executionDepth.invocations, commands, fs, limits: { maxSyntaxDepth: 1 }, fileOpenings: executionDepth.fileOpenings, predicateChecks: executionDepth.predicateChecks, directoryChecks: executionDepth.directoryChecks, descriptorResolutions: executionDepth.descriptorResolutions, globStats: executionDepth.globStats, directoryOpenings: executionDepth.directoryOpenings }), /snapshot|Syntax depth/i);
  } finally { await fs.destroy(); }
});
