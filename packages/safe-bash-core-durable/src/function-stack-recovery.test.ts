import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

test('raw function names survive stack expansion and every restored boundary', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([...bytes('function x'), 255, ...bytes(' { printf "%s\\n" "\${FUNCNAME[@]}"; }; outer(){ x'), 255, ...bytes('; }; outer')]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual([...execution.result.stdout], [...bytes('x'), 255, ...bytes('\nouter\n')]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a streamed source retains its stack entry across input units and function returns', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `outer(){ source <(printf '%s\n' 'inner(){ printf "<%s>" "\${FUNCNAME[@]}"; }; inner' 'printf "[%s]" "\${FUNCNAME[@]}"'); }; outer; declare -p FUNCNAME`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  let buffered = false, sourceUnits = 0;
  try {
    for (let count = 0; count < 2000; count++) {
      const event = await execution.step(), snapshot = execution.snapshot();
      if (event.kind === 'before-source-unit') sourceUnits++;
      buffered ||= Object.values(JSON.parse(snapshot).pipes).some(pipe => (pipe as { bytes: number[]; position: number }).bytes.length > (pipe as { position: number }).position);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(buffered); assert.ok(sourceUnits >= 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<inner><source><outer>[source][outer]declare -a FUNCNAME\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a signal at function-leave observes the active call before its stack entry is removed', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'record "\${FUNCNAME[@]}"' USR1; f(){ :; }; f; record end "\${FUNCNAME[@]}"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'function-leave') { sent = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent);
    assert.deepEqual(rows, [['f'], ['end']]);
  } finally { await fs.destroy(); }
});

test('snapshots reject forged function stack values and ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'outer(){ inner; }; inner(){ :; }; outer';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === ':') break;
    }
    const snapshot = execution.snapshot();
    assert.deepEqual(JSON.parse(snapshot).variables.FUNCNAME.elements, [['0', 'inner'], ['1', 'outer']]);
    for (const mutation of ['value', 'index', 'type', 'marker', 'name', 'unassigned', 'owner', 'missing-owner', 'foreign-owner', 'version']) {
      const state = JSON.parse(snapshot), value = state.variables.FUNCNAME, frame = state.frames.findLast((frame: { kind: string }) => frame.kind === 'call');
      if (mutation === 'value') value.elements[0][1] = 'forged';
      if (mutation === 'index') value.elements[0][0] = '99';
      if (mutation === 'type') value.kind = 'associative';
      if (mutation === 'marker') value.callStack = false;
      if (mutation === 'name') state.variables.forged = value;
      if (mutation === 'unassigned') value.unassigned = true;
      if (mutation === 'owner') frame.stacked = false;
      if (mutation === 'missing-owner') delete frame.stacked;
      if (mutation === 'foreign-owner') state.frames.at(-1).stacked = true;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('an imported FUNCNAME cannot replace or export the shell stack', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME';
  try {
    const execution = new DurableExecution(source, { fs, commands, env: { FUNCNAME: 'forged' } });
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a FUNCNAME=([0]="f")\ndeclare -a FUNCNAME\n');
  } finally { await fs.destroy(); }
});


test('function stack maintenance consumes the restored work budget', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'outer(){ inner; }; inner(){ :; }; outer';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'function-enter' && event.name === 'inner') break;
    }
    const snapshot = execution.snapshot(), used = JSON.parse(snapshot).patternSteps;
    const restricted = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: used + 1 } });
    const restored = DurableExecution.restore(source, restricted.snapshot(), { fs, commands, limits: { maxPatternSteps: used + 1000 }, fileOpenings: restricted.fileOpenings, predicateChecks: restricted.predicateChecks, directoryChecks: restricted.directoryChecks, descriptorResolutions: restricted.descriptorResolutions, globStats: restricted.globStats, directoryOpenings: restricted.directoryOpenings });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxPatternSteps, used + 1);
    await assert.rejects(restored.run(), /[Pp]attern work limit/);
  } finally { await fs.destroy(); }
});
