import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('scalar append preserves late values, unset prefixes and left-to-right bindings across recovery', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 };
  } }]);
  const source = `set -u; x+=a; x+=b; x+= x+=c; text=' * x '; x+=$text; record "$x";
    x=old; x+=a y=$x x+=b; record "$x" "$y";
    unset x; x+=\${x:=new}; record "$x"; x=1; x+=$((x=2)); record "$x";
    unset x; x+=\${x:=new} record "\${x-}"; record "$x";
    x=; x+=\${x:=new} record "$x"; record "$x";
    unset x; x+=$((x=2)) record "\${x-}"; record "$x";
    x=1; x+=$((x=2)) record "$x"; record "$x";
    x=old; x+=a x+=b record "$x"; record "$x";
    unset x; empty=; x+=\${x:=new} $empty; record "$x";
    x+\\
=tail; record "$x";
    __proto__+=a; constructor+=b; toString+=c; __proto__+=d; record "$__proto__" "$constructor" "$toString"`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 300; count++) {
        const event = await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.stderr.length, 0);
      assert.deepEqual(rows, [['abc * x ', ''], ['oldab', 'olda', ''], ['newnew', ''], ['22', ''],
        ['', 'new'], ['new', ''], ['', 'newnew'], ['new', ''], ['', '2'], ['2', ''], ['1', '22'], ['2', ''],
        ['old', 'oldab'], ['old', ''], ['newnew', ''], ['newnewtail', ''], ['ad', 'b', 'c', '']]);
    }
  } finally { await fs.destroy(); }
});

test('append retains completed captures and selected prefix values through signals and every boundary', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 }; } },
  ]);
  const source = 'trap "x=signal" USR1; x=base; x+=a$(emit b)$(emit c); record "$?" "$x"; x=old; export x+=tail; record "$x"; unset x; x+=${x:=new} record "${x-}"; record "$x"';
  const signalled = new Set<number>();
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      const parent = (JSON.parse(execution.snapshot()) as Snapshot).frames.at(-2);
      if ((event.kind === 'before-dispatch' && [source.indexOf('x+=a'), source.indexOf('export x+=')].includes(event.offset) || event.kind === 'parameter-enter' && parent?.kind === 'word' && parent.prefix) && !signalled.has(event.offset)) {
        signalled.add(event.offset); execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(signalled.size, 3);
    assert.deepEqual(effects, ['b', 'c']);
    assert.deepEqual(rows, [['7', 'baseabc', ''], ['signaltail', 'signaltail'], ['', 'signal'], ['signal', '']]);
  } finally { await fs.destroy(); }
});

test('append resumes through function, eval and child scopes without leaking local bindings', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=root; f() { local x+=a; eval \'x+=b; (x+=child; record "$x"); record "$x"\'; x+=pipe record "$x" | :; return; }; f; record "$x"; trap \'record "$x"\' EXIT; x+=$((x=2, 1/0)); record wrong';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 1);
    assert.match(new TextDecoder().decode(execution.result.stderr), /division by 0/);
    assert.deepEqual(rows, [['abchild'], ['ab'], ['ab'], ['root'], ['2']]);
  } finally { await fs.destroy(); }
});

test('live append pauses retain an unset-prefix decision and restore without repeating a capture', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('new')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 }; } },
  ]);
  const source = 'x+=${x:=$(emit)} record "${x-}"; record "$x"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 3 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'parameter-leave' && effects === 1) { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot();
    assert.equal((JSON.parse(snapshot) as Snapshot).variables.x, undefined);
    assert.equal(effects, 1);
    controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 100 } });
    await restored.run();
    assert.deepEqual(rows, [['', 'new'], ['new', '']]);
    assert.equal(effects, 1);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).limits.maxCommands, 3);
    const limited = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 1 } });
    await assert.rejects(limited.run(), /command limit/i);
    assert.equal(effects, 1);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test('append snapshot markers reject impossible word owners and old checkpoint formats', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'x+=${x:=new} :';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    while ((await execution.step()).kind !== 'parameter-enter') { /* Reach the pending RHS. */ }
    const snapshot = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { state.version = 30 as Snapshot['version']; },
      (state: Snapshot) => { const frame = state.frames.find(frame => frame.kind === 'word')!; if (frame.kind === 'word') frame.appendUnset = false as true; },
      (state: Snapshot) => { const frame = state.frames.find(frame => frame.kind === 'simple')!; if (frame.kind === 'simple') frame.args = []; },
    ]) {
      const state = JSON.parse(snapshot) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid durable shell snapshot/);
    }
    await DurableExecution.restore(source, snapshot, { commands, fs }).run();
    const ordinary = new DurableExecution(': ${x:=new}', { commands, fs });
    while ((await ordinary.step()).kind !== 'parameter-enter') { /* Reach an ordinary argument. */ }
    const forged = JSON.parse(ordinary.snapshot()) as Snapshot;
    const word = forged.frames.find(frame => frame.kind === 'word')!;
    if (word.kind === 'word') word.appendUnset = true;
    assert.throws(() => DurableExecution.restore(': ${x:=new}', JSON.stringify(forged), { commands, fs }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

test('local append uses local and temporary bindings and restores caller state', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 };
  } }]);
  const source = `x=root;
    f() { local x+=a; record "$x"; local x+=b; record "$x"; }; f; x=temp f; record "$x";
    g() { x=temp local x; record "$x"; local x=own; x=next local x; record "$x";
      x=temp local x+=a x+=b; record "$x"; x=temp local x=first x+=c; record "$x"; }; g; record "$x";
    inner() { local x+=i; record "$x"; }; outer() { local x=outer; inner; record "$x"; }; outer;
    f() { x=temp eval 'local x+=a; record "$x"'; record "$x"; }; f; record "$x";
    f() { local x+=\${x:=new}; record "$x"; }; unset x; f; record "$x";
    x=1; f() { local x+=$((x=2)); record "$x"; }; f; record "$x";
    set -u; f() { local missing+=; record "$missing"; }; f`;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 400; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['a', ''], ['ab', ''], ['tempa', 'tempa'], ['tempab', 'tempab'], ['root', ''],
      ['temp', 'temp'], ['next', 'next'], ['tempb', 'tempb'], ['tempc', 'tempc'], ['root', ''], ['i', ''], ['outer', ''],
      ['tempa', 'tempa'], ['root', ''], ['root', ''], ['new', ''], ['new', ''], ['2', ''], ['2', ''], ['', '']]);
  } finally { await fs.destroy(); }
});

test('export append preserves recorded prefix and export-removal semantics', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 };
  } }]);
  const source = `export x+=a x+=b; record "$x"; arg='x+=a b*'; export "$arg"; record "$x";
    unset x; export x+=\${x:=new}; record "$x"; x=1; export x+=$((x=2)); record "$x";
    x=old; x=temp export x+=a; record "$x"; x=temp export x+=a x+=b; record "$x";
    x=temp export x=chosen x+=c; record "$x"; x=old; x=temp export x+=\${x:=z}; record "$x";
    export -n x; x=old; x=temp export -n x+=a x+=b; record "$x";
    export x; x=temp export -n x+=c; record "$x";
    unset x; set -u; export x+=b; record "$x"`;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 240; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['ab', 'ab'], ['aba b*', 'aba b*'], ['newnew', 'newnew'], ['22', '22'], ['a', 'a'], ['b', 'b'], ['c', 'c'],
      ['old', 'old'], ['oldab', ''], ['oldabc', 'oldabc'], ['b', 'b']]);
  } finally { await fs.destroy(); }
});

test('append operands retain scalar quoting while ordinary arguments still expand pathnames', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/x+=one.txt', new Uint8Array());
  const source = `record x+=*.txt; x+=*.txt; export y+=' a b*'; f() { arg='z+= c d*'; local "$arg"; record "$x" "$y" "$z"; }; f`;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['x+=one.txt'], ['*.txt', ' a b*', ' c d*']]);
  } finally { await fs.destroy(); }
});
