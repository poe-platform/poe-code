import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('arithmetic array lvalues retain assignment order and selected indices across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'a=(1 2 3); i=0; ((a[i++]+=10)); record "$i" "${a[@]}"', expected: ['1','11','2','3'] },
    { source: 'a=(4 5); i=0; record "$((a[i++]=i+=10))" "$i" "${a[@]}" "${!a[@]}"', expected: ['10','11','4','5','10','0','1','10'] },
    { source: 'a=(4 5); i=0; record "$((a[i++]+=i+=10))" "$i" "${a[@]}" "${!a[@]}"', expected: ['15','11','15','5','0','1'] },
    { source: 'a=(4 5); i=0; record "$((a[i++]++))" "$i" "${a[@]}"', expected: ['4','1','5','5'] },
    { source: 'a=(2 4 6); indices=(2 0); i=0; record "$((a[indices[i++]]++))" "$i" "${a[@]}"', expected: ['6','1','2','4','7'] },
    { source: "a=(4 5); x='a[i++]'; i=0; record \"$((x+x))\" \"$i\" \"${a[@]}\"", expected: ['9','2','4','5'] },
    { source: "a=('a[1]+1' 4); record \"$((a[0]))\"", expected: ['5'] },
    { source: 'a=(4 5); i=0; ((0 && (a[i++]=9))); ((1 || (a[i++]+=9))); record "$i" "${a[@]}"', expected: ['0','4','5'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.pop(), fixture.expected, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('arithmetic associative references preserve shell key expansion through checkpoint restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'declare -A a=([key]=4); k=key; ((a[$k]+=2)); record "${a[key]}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['6']]);
  } finally { await fs.destroy(); }
});

test('arithmetic element reads distinguish absent variables, sparse elements and negative scalar subscripts', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'set -u; a=(1); ((a[1]++)); record "$?" "${a[@]}"', expected: ['1','1','1'], errors: 0 },
    { source: 'set -u; a=([2]=7); record "$((a))" "$((a[1]))"', expected: ['0','0'], errors: 0 },
    { source: 'a=(1); ((a[]++)); record "$?" "${a[@]}"', expected: ['1','1'], errors: 1 },
    { source: 'a=5; ((a[-1])); record "$?" "${a[@]}"', expected: ['1','5'], errors: 1 },
    { source: 'a=5; ((a[-1]++)); record "$?" "${a[@]}"', expected: ['1','1'], errors: 1 },
    { source: 'a=5; ((a[-2]+=2)); record "$?" "${a[@]}"', expected: ['0','5'], errors: 2 },
    { source: 'a=(); ((a[-1]=2)); record "$?" "${a[@]}"', expected: ['0'], errors: 1 },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.pop(), fixture.expected, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stderr).split('bad array subscript').length - 1, fixture.errors);
    }
  } finally { await fs.destroy(); }
});

test('expanded associative arithmetic keys retain punctuation as data and run substitutions once', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'key', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode(']')); return { exitCode: 0 }; } },
  ]);
  const fixtures = [
    ...[']', '[', '"', 'space key', '$(key)'].map(key => ({ source: `declare -A a; k='${key}'; a[$k]=4; ((a[$k]++)); record "\${a[$k]}"`, expected: ['5'] })),
    { source: "declare -A a=([']']=4); ((a[$(key)]++)); record \"${a[']']}\"", expected: ['5'] },
    { source: "declare -A a=([']']=4); x='a[$(key)]'; ((x++)); record \"$x\" \"${a[']']}\"", expected: ['5','4'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.pop(), fixture.expected, fixture.source);
    }
    assert.equal(calls, 2);
  } finally { await fs.destroy(); }
});

test('arithmetic array references work in conditions, loops, parameter indices, unset and assignment prefixes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'a=(1 2); [[ a[0]++ -lt a[1]++ ]]; record "$?" "${a[@]}"', expected: [['0','2','3']] },
    { source: "a=(1 2); b=(8 9 10); unset 'b[a[0]++]'; record \"${a[@]}\" \"${b[@]}\"", expected: [['2','2','8','10']] },
    { source: 'a=(1 2); b=(8 9 10); record "${b[a[0]++]}" "${a[@]}"', expected: [['9','2','2']] },
    { source: 'a=(1 2); b[a[0]++]=7; record "${a[@]}" "${b[@]}" "${!b[@]}"', expected: [['2','2','7','1']] },
    { source: 'a=(1 2); for ((a[0]=0; a[0]<3; a[0]++)); do record "${a[@]}"; done', expected: [['0','2'],['1','2'],['2','2']] },
    { source: 'a=(1 2); f() { local a=(9 10); ((a[0]++)); record "${a[@]}"; }; f; record "${a[@]}"', expected: [['10','10'],['1','2']] },
    { source: 'a=(1 2); ( ((a[0]++)); record "${a[@]}" ); record "${a[@]}"', expected: [['2','2'],['1','2']] },
    { source: 'i=2 a=([0]=4 [1]=5) x=$((a[i-1]++)); record "$x" "${a[@]}" "$i"', expected: [['5','4','6','2']] },
    { source: "declare -A a; k=$'\\377'; a[$k]=4; ((a[$k]++)); record \"${a[$k]}\"", expected: [['5']] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.splice(0), fixture.expected, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('arithmetic array checkpoints reject forged reference ownership and retain cumulative budgets', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=(4 5); i=0; ((a[i++]+=2))';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    let selection = '', assignment = '';
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'a') selection = execution.snapshot();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'a') { assignment = execution.snapshot(); break; }
    }
    assert.ok(selection); assert.ok(assignment);
    for (const mutation of ['source', 'parent', 'prefix', 'cursor', 'missing-child']) {
      const state = JSON.parse(selection);
      const frame = state.frames.at(-1);
      if (mutation === 'source') frame.subscript = 'different++';
      if (mutation === 'parent') frame.name = 'different';
      if (mutation === 'prefix') frame.prefix = !frame.prefix;
      if (mutation === 'cursor') frame.reference = 99999;
      if (mutation === 'missing-child') state.frames.pop();
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    for (const mutation of ['name', 'numeric-key', 'pending', 'version']) {
      const state = JSON.parse(assignment), evaluation = state.frames.at(-1).evaluation;
      if (mutation === 'name') evaluation.frames.at(-1).selected.name = 'different';
      if (mutation === 'numeric-key') evaluation.frames.at(-1).selected.key = 'not-an-index';
      if (mutation === 'pending') evaluation.frames.at(-1).selected = null;
      if (mutation === 'version') state.version = 63;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const used = JSON.parse(assignment).arithmeticSteps;
    execution = DurableExecution.restore(source, assignment, { fs, commands, limits: { maxArithmeticSteps: used } });
    await assert.rejects(execution.step(), /Arithmetic work limit/);
    assert.throws(() => execution.snapshot(), /Execution failed/);
  } finally { await fs.destroy(); }
});

test('nested arithmetic subscript evaluators share the depth ceiling', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const execution = new DurableExecution("x='a[x]'; ((x))", { fs, commands, limits: { maxArithmeticDepth: 4, maxArithmeticSteps: 2000 } });
    await assert.rejects(execution.run(), /Arithmetic depth limit/);
  } finally { await fs.destroy(); }
});
