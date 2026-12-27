import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('local option capture reads handler changes at its pending declaration boundary', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set -a' USR1; f(){ local -; set +a; }; f; shopt -po allexport";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration' && event.argument === '-') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set -o allexport\n');
  } finally { await fs.destroy(); }
});

test('function return restores its saved options after a signal without repeating the body', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "trap 'set +a -f' USR1; set -a; f(){ local -; set +a; effect; }; f; shopt -po allexport noglob";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'function-leave') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set -o allexport\nset +o noglob\n');
  } finally { await fs.destroy(); }
});

test('source and eval update the enclosing function option save without restoring it at source return', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/scope', new TextEncoder().encode('local -; set -f; return 0'));
  const source = "f(){ . /scope; shopt -po noglob; eval 'local -; set +f -a'; }; f; shopt -po noglob allexport";
  let execution = new DurableExecution(source, { fs, commands }), replaced = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!replaced && event.kind === 'source-enter') { replaced = true; await writeFuseFile(fs, '/scope', new TextEncoder().encode('set -a; return 7')); }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(replaced);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set -o noglob\nset -o noglob\nset +o allexport\n');
  } finally { await fs.destroy(); }
});

test('streaming child scopes can replace inherited option saves without changing the parent save', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'f(){ local -; { set -f; local -; set -a; local -p; } | { set -a; local -; read line; declare -p line; }; shopt -po allexport noglob; }; f; shopt -po allexport noglob';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -x line="local -"\nset +o allexport\nset +o noglob\nset +o allexport\nset +o noglob\n');
  } finally { await fs.destroy(); }
});

test('errexit cleanup retains active options for EXIT after function frames have unwound', async () => {
  const fs = createMemoryFuseFileSystem(); let failures = 0;
  const commands = new CommandRegistry([{ name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } }]);
  const source = "trap 'shopt -po allexport noglob' EXIT; f(){ local -; set -aef; fail; }; f";
  let execution = new DurableExecution(source, { fs, commands }), unwound = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'EXIT') {
        const state = JSON.parse(execution.snapshot());
        assert.ok(state.allexport); assert.ok(state.noglob);
        assert.equal(state.frames.some((frame: { kind: string }) => frame.kind === 'call'), false); unwound = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(unwound); assert.equal(failures, 1); assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set -o allexport\nset -o noglob\n');
  } finally { await fs.destroy(); }
});

test('saved local options validate their keys, values, owner and snapshot version before host effects', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'f(){ local -; set -a; effect; }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step(); if (event.kind === 'before-dispatch' && event.args[0] === 'effect') break;
    }
    const snapshot = execution.snapshot();
    for (const mutation of ['missing', 'extra', 'value', 'array', 'null', 'frame', 'phase', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.find((frame: { kind: string }) => frame.kind === 'call'); assert.ok(frame.localOptions);
      if (mutation === 'missing') delete frame.localOptions.noglob;
      if (mutation === 'extra') frame.localOptions.nullglob = false;
      if (mutation === 'value') frame.localOptions.allexport = 1;
      if (mutation === 'array') frame.localOptions = [];
      if (mutation === 'null') frame.localOptions = null;
      if (mutation === 'frame') { state.frames.at(-1).localOptions = frame.localOptions; delete frame.localOptions; }
      if (mutation === 'phase') frame.phase = 'enter';
      if (mutation === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    assert.equal(calls, 0);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(calls, 1); assert.equal(JSON.parse(restored.snapshot()).allexport, false);
  } finally { await fs.destroy(); }
});

test('a live pause at function return preserves its saved options and cumulative command budget', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), reached = Promise.withResolvers<void>();
  const source = 'f(){ local -; set -f; }; f; :';
  const execution = new DurableExecution(source, { fs, commands });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'function-leave') { reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot); assert.equal(state.noglob, true);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: state.commands } });
    assert.equal((await restored.step()).kind, 'after-command'); assert.equal(JSON.parse(restored.snapshot()).noglob, false);
    await assert.rejects(restored.run(), /Command limit/);
    execution.resume(); assert.equal((await running).exitCode, 0); assert.equal(JSON.parse(execution.snapshot()).noglob, false);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running.catch(() => {}); await fs.destroy(); }
});

test('child option saves validate inherited state inside subshells, substitutions and pipeline tasks', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const body of ['(effect)', 'value=$(effect)', 'effect | :']) {
      const source = 'f(){ local -; ' + body + '; }; f', execution = new DurableExecution(source, { fs, commands });
      let reached = false;
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        if (event.kind === 'before-dispatch' && event.args[0] === 'effect') { reached = true; break; }
      }
      assert.ok(reached); const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      const task = body.includes('|') ? Object.values(state.tasks)[0] : state;
      const frames = (task as { frames: { kind: string; localOptions?: Record<string, unknown> }[] }).frames;
      const frame = frames.findLast(frame => ['subshell', 'substitution', 'pipeline'].includes(frame.kind));
      assert.ok(frame?.localOptions); frame.localOptions.noglob = 'forged';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      assert.equal((await DurableExecution.restore(source, snapshot, { fs, commands }).run()).exitCode, 0);
    }
    assert.equal(calls, 3);
  } finally { await fs.destroy(); }
});
