import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("arithmetic ASTs preserve precedence, integer bases, int64 wrapping and operator results across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record "$((1+2*3))" "$(((1+2)*3))" "$((2**3**2))" "$((-2**2))" "$((1<<64))" "$((9223372036854775807+1))"; record "$((010))" "$((16#ff))" "$((64#_))" "$((0xff))" "$((5/-2))" "$((-5%3))" "$((1<<-1))"; record "$((~0))" "$((!0))" "$((7&3))" "$((4|1))" "$((7^3))" "$((8>>2))" "$((3<4))" "$((3>=4))" "$((3==3))" "$((3!=3))"; record "$(( ))" "$((\"1\"+2))" "$((1?2:3))" "$((2*-3))"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['7', '9', '512', '4', '1', '-9223372036854775808'], ['8', '255', '63', '255', '-2', '-2', '-9223372036854775808'],
      ['-1', '1', '3', '5', '4', '2', '1', '0', '1', '0'], ['0', '3', '2', '-6']]);
  } finally { await fs.destroy(); }
});

test("arithmetic assignments and increments pause before mutation and never repeat completed writes", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const writes: [string | number[], string][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=3; record "$((x++ + ++x))" "$x"; record "$((a=b=5, a+=3, a*=2, a/=4, a%=3, a<<=2, a>>=1, a|=4, a^=1, a&=6, a-=1, a))" "$a" "$b"; record "$((--x + x--))" "$x"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment') {
        writes.push([event.name, event.value]);
        if (writes.length === 1) assert.equal((JSON.parse(execution.snapshot()) as Snapshot).variables.x, '3');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['8', '5'], ['5', '5', '5'], ['8', '3']]);
    assert.deepEqual(writes, [['x', '4'], ['x', '5'], ['b', '5'], ['a', '5'], ['a', '8'], ['a', '16'], ['a', '4'], ['a', '1'], ['a', '4'], ['a', '2'], ['a', '6'], ['a', '7'], ['a', '6'], ['a', '5'], ['x', '4'], ['x', '3']]);
  } finally { await fs.destroy(); }
});

test("arithmetic recursively reads expression values but short circuits name evaluation and mutations", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set -u; a="b+2"; b=3; x=; record "$((a))" "$((x))" "$((0 && missing))" "$((1 || missing))" "$((1 ? 3 : missing))" "$((0 ? missing : 4))"; record "$((0 && (b=9), 1 || (b=10), b))" "$b"; expr="b+=2"; record "$((expr + expr))" "$b"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['5', '0', '0', '1', '3', '4'], ['3', '3'], ['12', '7']]);
  } finally { await fs.destroy(); }
});

test("arithmetic expands nested shell words before evaluation and preserves assignment-prefix lookup", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'number', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=3; record "$((1 + $(number) + ${x:-1} + $((2+1))))" "$((0 && $(number)))"; x=10; x=3 y=$((++x)); record "$x" "$y"; x=10; unset y; x=3 y=$((++x)) :; record "$x" "${y-unset}"; x=10; x=3 : "$((++x))"; record "$x"; set -- 4 5; record "$(number)$(( $1 + ${2} ))"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 230; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 3);
    assert.deepEqual(rows, [['9', '0'], ['4', '4'], ['4', 'unset'], ['11'], ['29']]);
  } finally { await fs.destroy(); }
});

test("arithmetic failures retain earlier writes and run EXIT after releasing locals and redirects", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|'))); return { exitCode: 0 };
  } }]);
  const fixtures: [string, string, RegExp][] = [
    ['a=1, 1/0', '1', /division by 0/], ['a=1, 2+', '1', /operand expected/], ['a=1, @', '1', /operand expected/],
    ['0 && (a=1, 2+)', 'old', /operand expected/], ['1 ? (a=2) : 2+', '2', /operand expected/],
    ['08', 'old', /base/], ['0 && 08', 'old', /base/], ['2**-1', 'old', /exponent/], ['1=(a=2)', 'old', /assignment/],
    ["'1'+2", 'old', /operand/],
  ];
  try {
    for (const [expression, value, diagnostic] of fixtures) {
      rows.length = 0;
      const source = `old=a; a=old; trap 'record "$a" "$local" "$?"; exit 0' EXIT; f() { local local=held; : "$(( ${expression} ))"; record wrong; }; f >/out; record wrong`;
      let execution = new DurableExecution(source, { commands, fs });
      let errors = 0;
      for (let count = 0; count < 200; count++) {
        const event = await execution.step();
        if (event.kind === 'before-arithmetic-error') { errors++; assert.equal(execution.result.stderr.length, 0); }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', expression);
      assert.equal(execution.result.exitCode, 0, expression);
      assert.equal(errors, 1, expression);
      assert.deepEqual(rows, [[value, '', '1']], expression);
      assert.match(new TextDecoder().decode(execution.result.stderr), diagnostic, expression);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '');
      assert.equal(new TextDecoder().decode(execution.result.stdout), value + '||1');
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic works in compound expansions, child scopes, dynamic source and retained documents", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const body = 'x=1; for n in $((x++)) $((++x)); do record "$n"; done; case $((x)) in $((1+2))) record chosen;; esac; ( : "$((x=9))" ); : "$((x=8))" | :; record "$x"; value=$( : "$((x=7))"; record child ); record "$x"; copy >"/$((x))" <<END\n$((x+=1))\nEND\nrecord "$x"';
  await writeFuseFile(fs, '/body', new TextEncoder().encode(body));
  const source = 'source /body';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/body', new TextEncoder().encode('exit 99'));
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['1'], ['3'], ['chosen'], ['3'], ['child'], ['3'], ['3']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/3')), '4\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("signals cannot replace an arithmetic write already selected and pending errors remain selected", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set -u; x=1; trap "x=99" USR1; trap "missing=late; set +u" USR2; trap \'record "$x" "$missing" "$?"\' EXIT; record "$((x++ + x))" "$x"; : "$((missing))"; record wrong';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment') execution.deliverSignal('USR1');
      if (event.kind === 'before-unbound-variable') execution.deliverSignal('USR2');
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['3', '2'], ['2', 'late', '127']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
  } finally { await fs.destroy(); }
});

test("live arithmetic pauses save unapplied writes and preserve cumulative work ceilings", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=1; record "$((x++))" "$x"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxArithmeticSteps: 1000 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-arithmetic-assignment') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot();
    const state = JSON.parse(snapshot) as Snapshot;
    assert.equal(state.variables.x, '1');
    assert.deepEqual(rows, []);
    controller.abort(); await stopped;
    const limited = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxArithmeticSteps: state.arithmeticSteps } });
    await assert.rejects(limited.run(), /Arithmetic work limit/);
    await assert.rejects(limited.run(), /Arithmetic work limit/);
    let restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxArithmeticSteps: 10000 } });
    for (let count = 0; count < 40; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished');
    assert.deepEqual(rows, [['1', '2']]);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).limits.maxArithmeticSteps, 1000);
    await assert.rejects(new DurableExecution('a=b; b=c; c=1; : "$((a))"', { commands, fs, limits: { maxArithmeticDepth: 2 } }).run(), /Arithmetic depth limit/);
  } finally { controller.abort(); await fs.destroy(); }
});

test("arithmetic snapshots reject forged expression ownership, nonnumeric values and incomplete continuations", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'x=1; : "$((x++))"';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 25; count++) {
      if ((await execution.step()).kind === 'before-arithmetic-assignment') break;
    }
    const snapshot = execution.snapshot();
    for (const mutation of ['source', 'operation', 'token', 'context', 'increment', 'program', 'written', 'value', 'phase', 'owner', 'counter', 'limit']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.at(-1)!;
      assert.equal(frame.kind, 'arithmetic');
      const evaluation = frame.evaluation!;
      if (mutation === 'source') evaluation.sources[0] = 'different++';
      else if (mutation === 'operation') Object.assign(evaluation.frames.at(-1)!, { operation: 999 });
      else if (mutation === 'token') Object.assign(evaluation.frames[0]!, { token: null });
      else if (mutation === 'context') {
        const program = evaluation.frames[0]!;
        assert.equal(program.kind, 'program');
        if (program.kind === 'program') Object.assign(program.token!, { context: 'value' });
      }
      else if (mutation === 'increment') Object.assign(evaluation.frames.at(-1)!, { afterIncrement: 'prefix' });
      else if (mutation === 'program') Object.assign(evaluation.frames.at(-1)!, { program: 999 });
      else if (mutation === 'written') Object.assign(evaluation.frames.at(-1)!, { written: 'NaN' });
      else if (mutation === 'value') evaluation.value = '9223372036854775808';
      else if (mutation === 'phase') Object.assign(evaluation.frames.at(-1)!, { phase: 'enter' });
      else if (mutation === 'owner') evaluation.frames.shift();
      else if (mutation === 'counter') state.arithmeticSteps = 0;
      else Reflect.deleteProperty(state.limits, 'maxArithmeticSteps');
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test("arithmetic errors keep shell-scope exits, pipeline statuses and entering EXIT statuses through recovery", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, number, string[][]][] = [
    ['trap \': "$((1/0))"; record wrong\' EXIT; exit 0', 0, []],
    ['trap \': "$((1/0))"; record wrong\' EXIT; exit 7', 7, []],
    ['trap \'record exit "$?"\' EXIT; if : "$((1/0))"; then record wrong; fi; record wrong', 1, [['exit', '1']]],
    ['x=1; value=$(x=2; : "$((1/0))"; record wrong); record parent "$?" "$x" "$value"', 0, [['parent', '1', '1', '']]],
    ['x=1; : "$((x=2,1/0))" | :; record parent "$?" "$x"', 0, [['parent', '0', '1']]],
    ['set -eo pipefail; trap \'record exit "$?"\' EXIT; : "$((1/0))" | :; record wrong', 1, [['exit', '1']]],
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
      assert.equal(new TextDecoder().decode(execution.result.stderr).split('\n').length, 2, source);
      assert.match(new TextDecoder().decode(execution.result.stderr), /division by 0/);
    }
    const bounded = new DurableExecution('trap "record wrong" EXIT; : "$((2**100))"', { commands, fs, limits: { maxArithmeticSteps: 20 } });
    rows.length = 0;
    await assert.rejects(bounded.run(), /Arithmetic work limit/);
    assert.equal(bounded.executionState, 'failed');
    assert.deepEqual(rows, []);
  } finally { await fs.destroy(); }
});

test("recursive arithmetic checkpoints retain their selected variable source and validate error continuations", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a="b+=1"; b=2; trap "a=99; b=90" USR1; record "$((a+a))" "$b"; set -u; : "$((missing))"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment') {
        const saved = JSON.parse(execution.snapshot()) as Snapshot;
        const frame = saved.frames.at(-1)!;
        assert.equal(frame.kind, 'arithmetic');
        const owner = frame.evaluation!.frames.find(entry => entry.kind === 'program' && entry.name === 'a')!;
        Object.assign(owner, { name: 'b' });
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /snapshot/i);
        execution.deliverSignal('USR1');
      }
      if (event.kind === 'before-unbound-variable') {
        const snapshot = execution.snapshot();
        for (const mutation of ['absent', 'name', 'message', 'phase']) {
          const saved = JSON.parse(snapshot) as Snapshot;
          const frame = saved.frames.at(-1)!;
          assert.equal(frame.kind, 'arithmetic');
          if (mutation === 'absent') frame.evaluation!.error = null;
          else if (mutation === 'name') frame.evaluation!.error!.name = 'different';
          else if (mutation === 'message') frame.evaluation!.error!.message = 'different';
          else Object.assign(frame.evaluation!.frames.at(-1)!, { phase: 'variable' });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /snapshot/i, mutation);
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['102', '3']]);
  } finally { await fs.destroy(); }
});
