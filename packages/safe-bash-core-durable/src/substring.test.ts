import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('scalar substrings preserve arithmetic indices, Unicode and negative bounds across every restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=abcdef; record "${x:1:2}" "${x: -2}" "${x:1:-1}" "${x:9}" "${x:2:0}" "${x::2}" "${x:1:}" "${x: }"; record "${x:1+1:2}" "${x:(1?2:3):2}" "${x:0?2:1:1}" "${x:1:0?1:2}"; x="a🙂éz"; record "${x:1:2}" "${x: -2:1}"; set -- abcdef; record "${1:1:2}" "${#:0:1}" "${?:0:1}"; x=abcdef; record "${x:9223372036854775807}" "${x: -9223372036854775808}" "${x:1:9223372036854775807}"';
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 250; count++) {
        const event = await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.stderr.length, 0);
      assert.deepEqual(rows, [['bc', 'ef', 'bcde', '', '', 'ab', '', 'abcdef'], ['cd', 'cd', 'b', 'bc'], ['🙂é', 'é'], ['bc', '1', '0'], ['', '', 'bcdef']]);
    }
  } finally { await fs.destroy(); }
});

test('signals preserve selected substring text, pending arithmetic writes and completed slice bounds', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "x=changed; i=9" USR1; x=abcdef; i=0; record "${x:i++:2}" "$x" "$i"; record "${x:1:2}"';
  let writes = 0;
  let slices = 0;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'i') { writes++; execution.deliverSignal('USR1'); }
      if (event.kind === 'before-parameter-slice' && slices++ === 0) execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(writes, 1);
    assert.equal(slices, 2);
    assert.deepEqual(rows, [['ab', 'changed', '9'], ['ha']]);
  } finally { await fs.destroy(); }
});

test('live substring pause retains both captures and original quotas before slicing', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=abcdef; record "${x:$(emit 1):$(emit 2)}"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxArithmeticSteps: 200, maxCommands: 4 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === 'before-parameter-slice') { reached.resolve(); return 'pause'; } } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    const state = JSON.parse(checkpoint) as Snapshot;
    assert.equal(effects, 2); assert.deepEqual(rows, []);
    controller.abort(); await stopped;
    const limited = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxArithmeticSteps: state.arithmeticSteps } });
    await assert.rejects(limited.run(), /arithmetic work limit/i);
    assert.deepEqual(rows, []);
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxArithmeticSteps: 1000, maxCommands: 100 } });
    await resumed.run();
    assert.deepEqual(rows, [['bc']]); assert.equal(effects, 2);
    assert.equal((JSON.parse(resumed.snapshot()) as Snapshot).limits.maxArithmeticSteps, 200);
    assert.equal((JSON.parse(resumed.snapshot()) as Snapshot).limits.maxCommands, 4);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test('substring snapshot validation rejects invalid indices, phases and prior formats before effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'x=abcdef; effect "${x:1:2}"';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    while ((await execution.step()).kind !== 'before-parameter-slice') { /* Stop before slicing. */ }
    const checkpoint = execution.snapshot();
    for (const mutate of [
      (frame: Record<string, unknown>) => { frame.start = -1; },
      (frame: Record<string, unknown>) => { frame.start = 7; },
      (frame: Record<string, unknown>) => { delete frame.start; },
      (frame: Record<string, unknown>) => { frame.part = 0; },
      (frame: Record<string, unknown>) => { frame.phase = 'error'; },
      (frame: Record<string, unknown>) => { frame.operands = []; },
      (frame: Record<string, unknown>) => { frame.value = '2.5'; },
      (frame: Record<string, unknown>) => { frame.value = '9223372036854775808'; },
    ]) {
      const state = JSON.parse(checkpoint);
      mutate(state.frames.at(-1));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid durable shell snapshot/);
    }
    const old = JSON.parse(checkpoint); old.version = 31;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth|snapshot/i);
    assert.equal(effects, 0);
    await DurableExecution.restore(source, checkpoint, { commands, fs }).run();
    assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('substring parsing retains nested arithmetic, source offsets and continued delimiters', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const effects: number[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(1); await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=abcdef; record "${x:1?${yes:-$(emit)}:0:1}" "${x:1:1?1:2}" "${x:0?1:0?2:3:1}" "${x:\\\n1:\\\n2}" "${x:0:${x:0:0}2}"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let observed = 0;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.indexOf('emit')) observed++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['c', 'b', 'd', 'bc', 'ab']]);
    assert.equal(observed, 1); assert.equal(effects.length, 1);
    const absent = await new DurableExecution('unset x; record "${x:#word}" "${x:%word}"', { commands, fs }).run();
    assert.equal(absent.exitCode, 0);
    assert.deepEqual(rows.at(-1), ['', '']);
    for (const rejected of ['record ${x:1']) {
      assert.throws(() => new DurableExecution(rejected, { commands, fs }), SyntaxError, rejected);
    }
  } finally { await fs.destroy(); }
});

test('substring selects its original value and evaluates only reachable offset and length effects', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[1])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=abcdef; record "${x:$((x=1234,1)):2}" "$x"; x=abcdef; record "${x:1:$((x=1234,2))}" "$x"; unset x; record "${x:$((i=1)):$((j=2))}" "${i-unset}" "${j-unset}"; x=; record "${x:$((i=1)):$((j=2))}" "$i" "${j-unset}"; record "${x:0:$((j=2))}" "$j"; x=abcdef; record "${x:$(emit offset 1):$(emit length 2)}" "${x:9:$(emit skipped 2)}" "${x: -99:$(emit skipped 2)}"; i=0; record "${x:i++:++i}" "$i"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 240; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['bc', '1234'], ['bc', '1234'], ['', 'unset', 'unset'], ['', '1', 'unset'], ['', '2'], ['bc', '', ''], ['ab', '2']]);
    assert.deepEqual(effects, ['offset', 'length']);
  } finally { await fs.destroy(); }
});

test('substring results use the parent quoting, splitting, globbing and prefix environment', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args, context.env.y ?? '']); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/one.txt', new Uint8Array());
  const source = 'x=" a:b "; IFS=:; record pre${x:1:3}post "${x:1:3}"; unset IFS; x="*.txt"; record ${x:0} "${x:0}"; x=old; x=abcdef y=${x:1:2} record "$x"; f() { local x=abcdef; eval \'record "${x:2:2}"\'; (x=child; record "${x:1:2}"); record "${x:1:2}"; }; f; record "${x:1:2}"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['prea', 'bpost', 'a:b', ''], ['one.txt', '*.txt', ''], ['old', 'bc'], ['cd', ''], ['hi', ''], ['bc', ''], ['ld', '']]);
  } finally { await fs.destroy(); }
});

test('substring errors retain earlier writes and EXIT status while nounset precedes index effects', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => { rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|'))); return { exitCode: 0 }; } }]);
  try {
    for (const [expression, options, value, message, released] of [
      ['${x:2: -9}', '', '0', /substring expression < 0/, false],
      ['${x:(i=1, 1\/0):2}', '', '1', /division by 0/, true],
      ['${x:1:(i=2, 2+)}', '', '2', /operand expected/, true],
      ['${x:#word}', '', '0', /operand expected/, true],
      ['${x:%word}', '', '0', /operand expected/, true],
      ['${missing:$((i=9)):2}', 'set -u;', '0', /missing: unbound variable/, false],
      ['${x:absent:2}', 'set -u;', '0', /absent: unbound variable/, false],
    ] as const) {
      rows.length = 0;
      const source = 'x=abcdef; i=0; trap \'record "$i" "$?"\' EXIT; ' + options + '{ record "' + expression + '"; record wrong; } >/out; record wrong';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      const expectedStatus = options ? 127 : 1;
      assert.equal(execution.result.exitCode, expectedStatus);
      assert.deepEqual(rows, [[value, String(expectedStatus)]], expression);
      assert.match(new TextDecoder().decode(execution.result.stderr), message);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), released ? '' : value + '|' + expectedStatus);
      if (released) assert.equal(new TextDecoder().decode(execution.result.stdout), value + '|' + expectedStatus);
      assert.equal(execution.files.size, 0);
    }
    for (const status of [0, 7]) {
      rows.length = 0;
      const source = 'x=abcdef; trap \'record "${x:2:-9}"; record wrong\' EXIT; exit ' + status;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.result.exitCode, status);
      assert.deepEqual(rows, []);
    }
  } finally { await fs.destroy(); }
});
