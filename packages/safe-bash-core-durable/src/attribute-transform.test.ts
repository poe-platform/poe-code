import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('attribute transforms retain scalar, array and unassigned metadata across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { setup: '', scalar: '', vector: [] },
    { setup: 'x=value', scalar: '', vector: [] },
    { setup: 'declare x', scalar: '', vector: [] },
    { setup: 'export x=value', scalar: 'x', vector: ['x'] },
    { setup: 'export x', scalar: 'x', vector: ['x'] },
    { setup: 'declare -a x', scalar: 'a', vector: ['a'] },
    { setup: 'x=()', scalar: 'a', vector: [] },
    { setup: 'x=(one two)', scalar: 'a', vector: ['a', 'a'] },
    { setup: 'x=([3]=three)', scalar: 'a', vector: ['a'] },
    { setup: 'declare -A x=([key]=value)', scalar: 'A', vector: ['A'] },
    { setup: 'declare -Ax x=([key]=value)', scalar: 'Ax', vector: ['Ax'] },
  ];
  try {
    for (const fixture of fixtures) {
      const source = (fixture.setup ? fixture.setup + '; ' : '') + 'record "${x@a}"; record "${x[@]@a}"; record "${x[*]@a}"; record "${x[0]@a}"';
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, fixture.setup);
      assert.deepEqual(rows.splice(0), [[fixture.scalar], fixture.vector, [fixture.vector.join(' ')], [fixture.scalar]], fixture.setup);
    }
  } finally { await fs.destroy(); }
});

test('attribute transforms retain selected subscripts, indirect targets and positional vectors', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=(one two); i=0; record "${x[i++]@a}" "$i" "${x[99]@a}"; export value=one; ref=value; target=(value); record "${!ref@a}" "${!target[@]@a}"; set -- a b; record "${@@a}" "${*@a}" "${1@a}" "${?@a}" "${#@a}"; IFS=:; record "${x[*]@a}" ${x[@]@a}; IFS=; record "${x[*]@a}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['a', '1', 'a'], ['x', 'x'], ['', '', ' ', '', '', ''], ['a:a', 'a', 'a'], ['aa']]);
  } finally { await fs.destroy(); }
});

test('attribute transforms see command-prefix export flags and restore surrounding function attributes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const source = 'x=one; f() { record "$captured"; }; x=temporary captured=${x@a} f; x=temporary captured=$(emit "${x@a}") f; x=one captured=${x@a}; record "$captured"; export x; g() { local -a x=(one two); record "${x@a}"; }; g; record "${x@a}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['x'], ['x'], [''], ['ax'], ['x']]);
  } finally { await fs.destroy(); }
});

test('nounset attribute reads distinguish missing scalar elements from empty and unassigned vectors', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'set -u; record "${missing@a}"', status: 127, rows: [] },
    { source: 'declare -a x; set -u; record "${x@a}"', status: 127, rows: [] },
    { source: 'x=(one); set -u; record "${x[3]@a}"', status: 127, rows: [] },
    { source: 'declare -a x; set -u; record "${x[@]@a}" "${x[*]@a}"', status: 0, rows: [['a', 'a']] },
    { source: 'x=(); set -u; record "${x[@]@a}" "${x[*]@a}"', status: 0, rows: [['']] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.deepEqual(rows.splice(0), fixture.rows, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('attribute checkpoints retain captured flags across signal changes and reject malformed metadata', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `declare -ax x=(one two); trap 'declare +x x' USR1; record "\${x[@]@a}"; record "\${x@a}"`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-transform' && !signalled) {
        const checkpoint = execution.snapshot();
        for (const mutation of ['flags', 'inconsistent', 'empty', 'phase', 'version']) {
          const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
          if (mutation === 'flags') frame.operands[0] = 'rax';
          if (mutation === 'inconsistent') frame.operands[1] = 'x';
          if (mutation === 'empty') frame.operands = [];
          if (mutation === 'phase') frame.phase = 'expand';
          if (mutation === 'version') state.version = 77;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
        }
        const limited = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: JSON.parse(checkpoint).patternSteps } });
        await assert.rejects(limited.step(), /Pattern work limit/);
        assert.deepEqual(rows, []);
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['ax', 'ax'], ['a']]);
  } finally { await fs.destroy(); }
});

test('attribute transforms in dynamic functions preserve captured vectors through bounded output', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = `eval 'f() { flags=("\${x[@]@a}"); declare -p flags; }'; x=(one two); f | while IFS= read -r line; do declare -p line; done`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- line="declare -a flags=([0]=\\"a\\" [1]=\\"a\\")"\n');
  } finally { await fs.destroy(); }
});

test('count transforms and indirect array operators remain distinct from lengths and key enumeration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- one two; value='one two'; refs=(value); record "\${#@Q}" "\${!refs[@]@Q}" "\${!refs[*]@U}" "\${!refs[@]#o}" "\${!refs[@]:1:2}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [["'2'", "'one two'", 'ONE TWO', 'ne two', 'ne']]);
  } finally { await fs.destroy(); }
});
