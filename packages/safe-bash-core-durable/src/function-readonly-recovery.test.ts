import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('readonly function flags stay isolated without restoring between child mutations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ :; }; (declare -fr f); value=$(declare -fr f); { declare -fr f; } | :; { declare -fr f; } & wait; f(){ : new; }; declare -Fp f';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    const result = await execution.run();
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(result.stdout), 'declare -f f\n');
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).functions.filter((entry: { readonly: boolean }) => entry.readonly).map((entry: { name: string }) => entry.name), []);
    assert.doesNotThrow(() => DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }));
  } finally { await fs.destroy(); }
});

test('a signal can protect a function after its definition was admitted but before it changes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ selected=old; }; trap 'declare -fr f' USR1; f(){ selected=new; }; f";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-command' && event.offset === source.indexOf('f(){ selected=new')) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.selected, 'old'); assert.deepEqual(state.functions.filter((entry: { readonly: boolean }) => entry.readonly).map((entry: { name: string }) => entry.name), ['f']);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'f: readonly function\n');
  } finally { await fs.destroy(); }
});

test('readonly operand progress survives signal changes without redefining earlier functions', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "f(){ selected=old; }; g(){ :; }; trap 'f(){ selected=new; }; unset -f g' USR1; declare -fr f g; status=$?; f";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration' && event.argument === 'g') {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.selected, 'old'); assert.equal(state.variables.status, '1');
    assert.deepEqual(state.functions.filter((entry: { readonly: boolean }) => entry.readonly).map((entry: { name: string }) => entry.name), ['f']); assert.equal(state.functions.find((entry: { name: string }) => entry.name === 'g'), undefined);
  } finally { await fs.destroy(); }
});

test('readonly function attributes survive streaming and background task checkpoints', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    for await (const bytes of context.stdin) await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const source = 'f(){ :; }; declare -fr f; { f(){ : child; }; declare -Fp f; } | copy; { unset -f f; declare -Fp f; } & wait; declare -Fp f';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -fr f\n'.repeat(3));
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'f: readonly function\nunset: f: cannot unset: readonly function\n');
  } finally { await fs.destroy(); }
});

test('a rejected definition unwinds errexit and executes EXIT cleanup once across restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "count=0; trap 'count=$((count+1))' EXIT; f(){ :; }; declare -fr f; set -e; f(){ : changed; }; reached=yes";
  let execution = new DurableExecution(source, { fs, commands });
  const boundaries: string[] = [];
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      boundaries.push((await execution.step()).kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.count, '1'); assert.equal(state.variables.reached, undefined);
    assert.ok(boundaries.includes('before-unwind')); assert.equal(boundaries.filter(kind => kind === 'trap-enter').length, 1);
  } finally { await fs.destroy(); }
});

test('readonly function snapshots reject malformed owners and altered declaration flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ :; }; declare -fr f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-declaration') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['duplicate', 'missing', 'type', 'readonlySet', 'readonlyUnset', 'functionMode', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'duplicate') state.functions.push({ ...state.functions[0] });
      if (mutation === 'missing') state.functions[0].name = 'missing';
      if (mutation === 'type') state.functions[0].readonly = {};
      if (mutation === 'readonlySet') frame.readonlySet = false;
      if (mutation === 'readonlyUnset') frame.readonlyUnset = true;
      if (mutation === 'functionMode') frame.functionMode = null;
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
