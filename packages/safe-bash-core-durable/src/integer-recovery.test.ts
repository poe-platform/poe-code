import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('integer metadata and declaration flags reject malformed snapshots before execution', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -i n=1; f(){ local -i n=2; declare -gi n=3; }; f';
  let execution = new DurableExecution(source, { fs, commands });
  let local = false, global = false, declaration = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      for (const integers of [null, true, ['n', 'n'], ['bad-name'], [0]]) {
        const forged = JSON.parse(snapshot); forged.integers = integers;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      }
      const frame = state.frames.findIndex((frame: { kind: string }) => frame.kind === 'declaration');
      if (frame >= 0) {
        declaration = true;
        const forged = JSON.parse(snapshot); forged.frames[frame].integerSet = !forged.frames[frame].integerSet;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      }
      const owner = state.frames.findIndex((frame: { locals?: Record<string, unknown> }) => frame.locals?.n);
      if (owner >= 0) {
        local = true;
        const forged = JSON.parse(snapshot); delete forged.frames[owner].locals.n.integer;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      }
      if (state.globalWrites.n) {
        global = true;
        const forged = JSON.parse(snapshot); forged.globalWrites.n.integer = 'yes';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(declaration && local && global, true);
    assert.equal(JSON.parse(execution.snapshot()).variables.n, '3');
  } finally { await fs.destroy(); }
});

test('a signal after integer evaluation cannot replay it or restore a removed attribute', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "i=0; trap 'declare +i n; n=changed' USR1; declare -i n='i++ + 7'; first=$n; n=2+3";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 240 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-integer-write') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.i, '1'); assert.equal(state.variables.first, '7'); assert.equal(state.variables.n, '2+3');
    assert.equal(state.integers.includes('n'), false); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('integer array assignments preserve selected subscripts and evaluated values during signals', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "i=0; declare -ai a; trap 'i=10' USR1; a[i++]=i++; declare -p a i";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-integer-write') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -ai a=([0]="1")\ndeclare -- i="10"\n');
  } finally { await fs.destroy(); }
});

test('integer arithmetic ceilings carry through restored local declarations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ local -i n=1+2; }; f', execution = new DurableExecution(source, { fs, commands, limits: { maxArithmeticSteps: 1 } });
  try {
    let found = false;
    for (let count = 0; count < 60; count++) if ((await execution.step()).kind === 'before-integer-value') { found = true; break; }
    assert.equal(found, true);
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxArithmeticSteps: 999 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(restored.run(), /arithmetic.*limit/i);
  } finally { await fs.destroy(); }
});

test('descriptor allocation preserves integer attributes and closing preserves the assigned number', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -i fd; exec {fd}<> /file; saved=$fd; exec {fd}>&-; same=$fd; fd=2+3; declare -p fd';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.saved, state.variables.same);
    assert.ok(Number(state.variables.saved) >= 10);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -i fd="5"\n');
  } finally { await fs.destroy(); }
});
