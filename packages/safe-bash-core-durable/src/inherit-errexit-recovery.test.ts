import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('a handler selects inherited errexit before a pending substitution enters', async () => {
  const fs = createMemoryFuseFileSystem(); let failures = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = "set -e; trap 'shopt -s inherit_errexit' USR1; value=$(fail; effect); effect";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'substitution-enter') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(execution.result.exitCode, 7);
    assert.equal(failures, 1); assert.equal(effects, 0); assert.equal(JSON.parse(execution.snapshot()).inherit_errexit, true);
  } finally { await fs.destroy(); }
});

test('disabling inheritance after entering a substitution preserves its active errexit setting', async () => {
  const fs = createMemoryFuseFileSystem(); let failures = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = "set -e; shopt -s inherit_errexit; value=$(trap 'shopt -u inherit_errexit' USR1; fail; effect)";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-dispatch' && event.args[0] === 'fail') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered); assert.equal(execution.result.exitCode, 7);
    assert.equal(failures, 1); assert.equal(effects, 0); assert.equal(JSON.parse(execution.snapshot()).inherit_errexit, true);
  } finally { await fs.destroy(); }
});

test('pipeline stage inheritance stays isolated while its substitution exits early', async () => {
  const fs = createMemoryFuseFileSystem(); let failures = 0, effects = 0; const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode('after')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -e; { shopt -s inherit_errexit; value=$(fail; effect); } | copy; value=$(fail; emit); record "$value"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(failures, 2); assert.equal(effects, 0); assert.deepEqual(rows, [['after']]);
    assert.equal(JSON.parse(execution.snapshot()).inherit_errexit, false);
  } finally { await fs.destroy(); }
});

test('a reconciled pending write exits its substitution without relaunch or following effects', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  let calls = 0, effects = 0, recoveries = 0, id = '';
  const commands = new CommandRegistry([
    { name: 'fail', execute: async context => { calls++; await context.stdout.write(new Uint8Array([88])); return { exitCode: 7 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = 'set -e; shopt -s inherit_errexit; value=$(fail; effect); effect';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command-write') { id = event.invocation; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot); controller.abort(); await assert.rejects(running);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: state.commands + 1 }, recoveries: new Map([[id, async (_context, pending) => {
      recoveries++; assert.equal(pending.length, 1); await pending[0]!.result; return { exitCode: 7 };
    }]]) });
    assert.equal((await restored.run()).exitCode, 7); assert.equal(calls, 1); assert.equal(recoveries, 1); assert.equal(effects, 0);
    assert.deepEqual([...restored.result.stdout], []); assert.equal(JSON.parse(restored.snapshot()).variables.value, 'X');
    // The enclosing assignment is admitted after its substitution has finished.
    assert.equal(JSON.parse(restored.snapshot()).commands, state.commands + 1);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('child and root EXIT traps retain their failing statuses and captured output through restore', async () => {
  const fs = createMemoryFuseFileSystem(); let failures = 0; const notices: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'notice', execute: async context => { notices.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = "set -e; shopt -s inherit_errexit; trap 'notice root \"$?\"' EXIT; value=$(trap 'notice child \"$?\"' EXIT; fail)";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7); assert.equal(failures, 1);
    assert.deepEqual(notices, [['child', '7'], ['root', '7']]); assert.equal(JSON.parse(execution.snapshot()).variables.value, 'child:7');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'root:7\n');
  } finally { await fs.destroy(); }
});

test('inheritance flags validate root, saved environment, pipeline and local option state', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const body of [':', '(:)', 'value=$(:)', ': | :', 'f(){ local -; :; }; f']) {
      const source = 'shopt -s inherit_errexit; ' + body;
      const execution = new DurableExecution(source, { fs, commands }); let snapshot = '';
      for (let count = 0; count < 100; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot());
        if (body.startsWith('f()') ? state.frames.some((frame: { localOptions?: unknown }) => frame.localOptions)
          : body.includes('|') ? Object.keys(state.tasks).length > 0 : body === '(:)' ? event.kind === 'subshell-enter'
          : body.includes('$(') ? event.kind === 'substitution-enter' : event.kind === 'after-command') { snapshot = execution.snapshot(); break; }
      }
      assert.ok(snapshot);
      for (const value of ['true', 1, null, undefined]) {
        const state = JSON.parse(snapshot); state.inherit_errexit = value;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      const state = JSON.parse(snapshot), frame = state.frames.find((frame: { saved?: unknown; localOptions?: unknown }) => frame.saved || frame.localOptions);
      if (body.includes('|')) (Object.values(state.tasks)[0] as { inherit_errexit: unknown }).inherit_errexit = 'true';
      else if (frame?.localOptions) delete frame.localOptions.inherit_errexit;
      else if (frame?.saved) frame.saved.inherit_errexit = null;
      else state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      assert.equal((await DurableExecution.restore(source, snapshot, { fs, commands }).run()).exitCode, 0);
    }
  } finally { await fs.destroy(); }
});
