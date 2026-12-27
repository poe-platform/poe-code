import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("arithmetic for loops checkpoint initialization, conditions, increments and body admission", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const events: [string, number][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'for ((i=0;i<3;i++)); do record "$i"; done; record "$i" "$?"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind.startsWith('loop-') && 'index' in event) events.push([event.kind, event.index]);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['0'], ['1'], ['2'], ['3', '0']]);
    assert.deepEqual(events, [['loop-initialize', 0], ['loop-condition', 0], ['loop-body', 0], ['loop-increment', 1], ['loop-condition', 1],
      ['loop-body', 1], ['loop-increment', 2], ['loop-condition', 2], ['loop-body', 2], ['loop-increment', 3], ['loop-condition', 3]]);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.iterations, 3);
    assert.equal(state.commands, 5);
  } finally { await fs.destroy(); }
});

test("nested arithmetic for transfers run the selected increment once and preserve mixed loop targets", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'for ((i=0;i<2;i++)); do for ((j=0;j<2;j++)); do continue 2; done; record wrong; done; record "$i" "$j"; for ((i=0;i<2;i++)); do for word in a; do break 2; done; record wrong; done; record "$i"; while :; do for ((i=0;i<2;i++)); do break 2; done; done; record "$i"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['2', '0'], ['0'], ['0']]);
  } finally { await fs.destroy(); }
});

test("arithmetic for headers preserve shell status and retain the last body status separately", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'number', execute: async context => { await context.stdout.write(new TextEncoder().encode('1')); return { exitCode: 7 }; } },
  ]);
  const source = 'fail; for ((i=0;i<2;i++)); do record "$?"; fail; done; record end "$?"; fail; for ((i=0;i<2;i+=$(number))); do record "$?"; done; record end "$?"; for ((0;0;0)); do record wrong; done; record zero "$?"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 250; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['1'], ['1'], ['end', '1'], ['1'], ['7'], ['end', '0'], ['zero', '0']]);
  } finally { await fs.destroy(); }
});

test("arithmetic for errors end the loop without triggering errexit, while expansion and nounset errors exit", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, number, string[][]][] = [
    ['set -e; for ((x=1,1/0;1;x++)); do record wrong; done; record "$?" "$x"', 0, [['1', '1']]],
    ['set -e; for ((x=1;x=2,1/0;x++)); do record wrong; done; record "$?" "$x"', 0, [['1', '2']]],
    ['set -e; for ((x=1;x<3;x=2,1/0)); do record "$x"; done; record "$?" "$x"', 0, [['1'], ['1', '2']]],
    ['for ((x=1;x=2,2+;x++)); do record wrong; done; record "$?" "$x"', 0, [['1', '2']]],
    ['set -u; trap \'record "$?" "$x"\' EXIT; for ((x=1;missing;x++)); do record wrong; done; record wrong', 127, [['127', '1']]],
    ['trap \'record "$?"\' EXIT; for ((x=1;$((1/0));x++)); do record wrong; done; record wrong', 1, [['1']]],
    ['set -e; trap \'record "$?"\' EXIT; for ((;;)); do ((0)); done; record wrong', 1, [['1']]],
  ];
  try {
    for (const [source, status, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150; count++) {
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

test("arithmetic for syntax distinguishes absent conditions from expanded empty strings and preserves nested words", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'number', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0]!)); return { exitCode: 0 }; } },
  ]);
  const source = 'empty=; for ((; ;)) { record empty; break; }; for ((;$empty;)) do record wrong; break; done; for ((;"";)); do record wrong; break; done; for ((;$(number "");)); do record wrong; break; done; for ((i=$(number 0);i<${limit:-$((1+1))};i+=$(number 1; :)));\ndo record "$i"; done';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['empty'], ['0'], ['1']]);
    assert.equal(effects, 4);
    const continuedSource = 'for ((; \\\n ;)); do record continued; break; done; for ((;" ";)); do record wrong; break; done';
    let continued = new DurableExecution(continuedSource, { commands, fs });
    for (let count = 0; count < 80; count++) {
      const event = await continued.step();
      continued = DurableExecution.restore(continuedSource, continued.snapshot(), { invocations: continued.invocations, commands, fs, fileOpenings: continued.fileOpenings, predicateChecks: continued.predicateChecks, directoryChecks: continued.directoryChecks, descriptorResolutions: continued.descriptorResolutions, globStats: continued.globStats, directoryOpenings: continued.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(continued.executionState, 'finished');
    assert.deepEqual(rows, [['empty'], ['0'], ['1'], ['continued']]);
    for (const malformed of ['for ((1;2)); do :; done', 'for ((1;2;3;4)); do :; done', 'for ((;;)); do done', 'for ((;;)); { }', 'for ((;;)); do :', 'for ((;;)) :']) {
      assert.throws(() => new DurableExecution('record wrong; ' + malformed, { commands, fs }), SyntaxError, malformed);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic for source, locals and redirections survive signals and retained file recovery", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 };
  } }]);
  const body = 'i=outer; f() { local i; for ((i=0;i<2;i++)); do record "$i"; done >/out; }; trap "i=99" USR1; f; record "$i"; for ((x=8;0;x++)); do :; done >/missing/file; record "${x-unset}"';
  await writeFuseFile(fs, '/body', new TextEncoder().encode(body));
  const source = 'source /body';
  let signaled = false;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/body', new TextEncoder().encode('exit 99'));
      if (event.kind === 'loop-body' && event.index === 0 && !signaled) { execution.deliverSignal('USR1'); signaled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(signaled);
    assert.deepEqual(rows, [['99'], ['outer'], ['unset']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '99\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("arithmetic for pauses preserve iteration quotas, header ownership and selected increments", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'for ((i=0;i<2;i++)); do record "$i"; done';
  const controller = new AbortController();
  const reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxLoopIterations: 1 } });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-arithmetic-assignment' && event.value === '1') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    const state = JSON.parse(checkpoint) as Snapshot;
    assert.equal(state.variables.i, '0');
    assert.equal(state.iterations, 1);
    assert.deepEqual(rows, [['0']]);
    controller.abort(); await stopped;
    for (const mutation of ['word', 'phase', 'index', 'owner']) {
      const saved = JSON.parse(checkpoint) as Snapshot;
      const frame = saved.frames.at(-1)!;
      assert.equal(frame.kind, 'arithmetic');
      if (mutation === 'word') frame.word = 0;
      else if (mutation === 'phase') Object.assign(saved.frames.at(-2)!, { phase: 'body' });
      else if (mutation === 'index') Object.assign(saved.frames.at(-2)!, { index: saved.iterations + 1 });
      else saved.frames.splice(-2, 1);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxLoopIterations: 100 } });
    await assert.rejects(restored.run(), /Loop iteration limit/);
    assert.deepEqual(rows, [['0']]);
    const denied = new DurableExecution(source, { commands, fs, limits: { maxCommands: 0 } });
    await assert.rejects(denied.run(), /Command limit/);
  } finally { controller.abort(); await fs.destroy(); }
});

test("signal handlers can leave arithmetic for headers and continue before body admission", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string, string[][]][] = [
    ['trap "break" USR1; for ((i=0;i<2;i++)); do record wrong; done; record "${i-unset}"', 'loop-initialize', [['unset']]],
    ['trap "continue" USR1; for ((i=0;i<2;i++)); do record "$i"; done; record end "${i-unset}"', 'loop-body', [['1'], ['end', '2']]],
    ['trap "break" USR1; for ((i=0;i<2;i++)); do record "$i"; done; record end "${i-unset}"', 'before-arithmetic-assignment', [['end', 'unset']]],
    ['trap "break" USR1; ! for ((i=0;i<2;i++)); do record wrong; done; record "$?"', 'before-arithmetic-assignment', [['1']]],
    ['trap "break" USR1; for ((;;)); do ! : "$((x=1))"; done; record "$?"', 'before-arithmetic-assignment', [['0']]],
  ];
  try {
    for (const [source, boundary, expected] of fixtures) {
      rows.length = 0;
      let signaled = false;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 180; count++) {
        const event = await execution.step();
        if (event.kind === boundary && !signaled) { execution.deliverSignal('USR1'); signaled = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', boundary);
      assert.ok(signaled, boundary);
      assert.deepEqual(rows, expected, boundary);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic for bodies retain child scopes and dynamic eval/trap ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'i=outer; for ((i=0;i<2;i++)); do record pipe "$i"; done | :; record "$i"; value=$(for ((i=0;i<2;i++)); do record child "$i"; done); record "$i"; eval \'for ((i=0;i<2;i++)); do record eval "$i"; done\'; trap \'for ((i=0;i<2;i++)); do record trap "$i"; done\' EXIT';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 350; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['pipe', '0'], ['pipe', '1'], ['outer'], ['child', '0'], ['child', '1'], ['outer'], ['eval', '0'], ['eval', '1'], ['trap', '0'], ['trap', '1']]);
  } finally { await fs.destroy(); }
});
