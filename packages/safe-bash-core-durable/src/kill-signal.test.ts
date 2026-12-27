import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  { source: 'trap "record caught" KILL; trap "record exit" EXIT; record ready; record after', signal: false },
  { source: 'trap "" KILL; trap "record exit" EXIT; record ready; record after', signal: false },
  { source: 'trap "record caught" KILL; trap "record ready; record after" USR1; trap "record exit" EXIT; record start', signal: true },
  { source: 'trap "record ready; record after" EXIT; exit 7', signal: false },
];
for (const fixture of fixtures) test('KILL cannot be caught, ignored, or deferred by a handler: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands }), killed = false, signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (fixture.signal && !signalled && event.kind === 'before-dispatch' && event.args[1] === 'start') { execution.deliverSignal('USR1'); signalled = true; }
      if (!killed && event.kind === 'before-dispatch' && event.args[1] === 'ready') { execution.deliverSignal('KILL'); killed = true; }
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(killed, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.deepEqual(rows, []); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('KILL cancels an opaque invocation despite a stored trap and preserves cancellation across restore', async () => {
  const fs = createMemoryFuseFileSystem(), completed = Promise.withResolvers<void>();
  let calls = 0, aborts = 0, records = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; context.signal!.addEventListener('abort', () => { aborts++; completed.resolve(); }, { once: true });
      await completed.promise; return { exitCode: 0 };
    } },
    { name: 'record', execute: () => { records++; return { exitCode: 0 }; } },
  ]);
  const source = 'trap "record caught" KILL; trap "record exit" EXIT; gate; record after';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!killed && event.kind === 'command-started') { execution.deliverSignal('KILL'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(calls, 1); assert.equal(aborts, 1); assert.equal(records, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { completed.resolve(); await fs.destroy(); }
});

test('KILL interrupts redirected errexit cleanup without rerunning the EXIT handler or retaining files', async () => {
  const fs = createMemoryFuseFileSystem(); let records = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'false', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: () => { records++; return { exitCode: 0 }; } },
  ]);
  const source = 'set -e; trap "record ready; record after" EXIT; { false; } > /output';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!killed && event.kind === 'before-dispatch' && event.args[1] === 'ready') { killed = true; execution.deliverSignal('KILL'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(killed, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(records, 0); assert.equal(execution.files.size, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('KILL snapshot validation rejects a handler, a nonfatal outcome, or an EXIT-handler target', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'trap ":" KILL; trap ":" EXIT; :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.offset === source.lastIndexOf(':')) { execution.deliverSignal('KILL'); break; }
    }
    assert.equal((await execution.step()).kind, 'signal');
    const signal = JSON.parse(execution.snapshot()) as Snapshot;
    const invalidSignal = structuredClone(signal); Object.assign(invalidSignal.frames.at(-1)!, { handler: invalidSignal.traps.KILL });
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalidSignal), { fs, commands }), /Invalid/);
    assert.equal((await execution.step()).kind, 'before-unwind');
    const unwind = JSON.parse(execution.snapshot()) as Snapshot;
    for (const patch of [{ status: 0 }, { action: 'return' }, { target: 0 }]) {
      const invalid = structuredClone(unwind); Object.assign(invalid.frames.at(-1)!, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 137);
  } finally { await fs.destroy(); }
});

test('KILL cancels owned pipeline stages without running their EXIT handlers', async () => {
  const fs = createMemoryFuseFileSystem(), stops: (() => void)[] = [];
  let calls = 0, aborts = 0, records = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const done = Promise.withResolvers<void>(); stops.push(done.resolve);
      context.signal!.addEventListener('abort', () => { aborts++; done.resolve(); }, { once: true });
      await done.promise; return { exitCode: 0 };
    } },
    { name: 'record', execute: () => { records++; return { exitCode: 0 }; } },
  ]);
  const source = 'trap "record root" EXIT; { trap "record child" EXIT; gate; } | gate; record after';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!killed && event.kind === 'command-started' && calls === 2) { execution.deliverSignal('KILL', '0'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(killed, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(execution.files.size, 0);
    assert.equal(calls, 2); assert.equal(aborts, 2); assert.equal(records, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { for (const stop of stops) stop(); await fs.destroy(); }
});

test('KILL escalates a pipeline already waiting for a blocked EXIT handler', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>(), stops: (() => void)[] = [];
  let calls = 0, aborts = 0, terminated = false, killed = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    calls++; const done = Promise.withResolvers<void>(); stops.push(done.resolve);
    context.signal!.addEventListener('abort', () => { aborts++; done.resolve(); }, { once: true });
    await done.promise; return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('{ trap "gate cleanup" EXIT; gate body; } | gate other', { fs, commands });
  const running = execution.run({ onBoundary: event => {
    if (event.kind !== 'command-started') return;
    if (!terminated && calls === 2) { terminated = true; execution.deliverSignal('TERM', '0'); }
    if (!killed && calls === 3) { killed = true; execution.deliverSignal('KILL', '0'); reached.resolve(); }
  } });
  try {
    await reached.promise; await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(execution.executionState, 'finished'); await running;
    assert.equal(execution.result.exitCode, 137); assert.equal(calls, 3); assert.equal(aborts, 3);
  } finally { for (const stop of stops) stop(); await running; await fs.destroy(); }
});

test('KILL dispositions can be listed by name or number and cannot outrank a queued KILL', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'trap "record caught" 0009; trap -p SIGKILL; trap "record other" USR1; record ready';
  let execution = new DurableExecution(source, { fs, commands }), killed = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!killed && event.kind === 'before-dispatch' && event.args[1] === 'ready') { execution.deliverSignal('USR1'); execution.deliverSignal('KILL'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(calls, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "trap -- 'record caught' SIGKILL\n");
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('pipeline cancellation snapshots require an owning unwind and a valid cancellation mode', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = ': | :', execution = new DurableExecution(source, { fs, commands });
  try {
    assert.equal((await execution.step()).kind, 'before-command');
    const saved = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(saved.frames.at(-1)!.kind, 'pipeline-join');
    for (const cancelling of [true, 'KILL', 'ignored']) {
      const invalid = structuredClone(saved); Object.assign(invalid.frames.at(-1)!, { cancelling });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
    }
  } finally { await execution.run(); await fs.destroy(); }
});

for (const body of ['( trap "record inner" EXIT; gate; ); record outer', 'record "$(trap "record inner" EXIT; gate)"', '( trap "record inner" EXIT; { gate; } > /inner; ) > /outer; record outer', 'record "$(trap "record inner" EXIT; gate > /inner)"']) test('KILL cancels a pipeline stage inside a nested scope: ' + body, async () => {
  const fs = createMemoryFuseFileSystem(), stops: (() => void)[] = [];
  let calls = 0, aborts = 0, records = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const done = Promise.withResolvers<void>(); stops.push(done.resolve);
      context.signal!.addEventListener('abort', () => { aborts++; done.resolve(); }, { once: true });
      await done.promise; return { exitCode: 0 };
    } },
    { name: 'record', execute: () => { records++; return { exitCode: 0 }; } },
  ]);
  const source = 'trap "record root" EXIT; { trap "record stage" EXIT; ' + body + '; } | gate; record after';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!killed && event.kind === 'command-started' && calls === 2) { execution.deliverSignal('KILL', '0'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(killed, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(execution.files.size, 0);
    assert.equal(calls, 2); assert.equal(aborts, 2); assert.equal(records, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { for (const stop of stops) stop(); await fs.destroy(); }
});

test('KILL releases a pipeline blocked on a shell write without a reader', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stops: (() => void)[] = [];
  let killed = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    const done = Promise.withResolvers<void>(); stops.push(done.resolve);
    context.signal!.addEventListener('abort', () => done.resolve(), { once: true });
    await done.promise; return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('missing |& gate', { fs, commands, signal: controller.signal, limits: { maxPipelineBytes: 1 } });
  const running = execution.run({ onBoundary: event => {
    if (!killed && event.kind === 'before-shell-write') { killed = true; execution.deliverSignal('KILL', '0'); }
  } });
  const settled = running.catch(() => undefined);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(killed, true); assert.equal(execution.executionState, 'finished'); await running;
    assert.equal(execution.result.exitCode, 137);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { controller.abort(); for (const stop of stops) stop(); await settled; await fs.destroy(); }
});

test('KILL interrupts a stage with pending shell output while its reader remains alive', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), release = Promise.withResolvers<void>();
  let killed: string | undefined, left = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('missing |& gate', { fs, commands, signal: controller.signal, limits: { maxPipelineBytes: 1 } });
  const running = execution.run({ onBoundary: event => {
    if (!killed && event.kind === 'before-shell-write') { killed = event.task; execution.deliverSignal('KILL', killed); }
    if (event.kind === 'pipeline-stage-leave' && event.task === killed) { left = true; release.resolve(); }
  } });
  const settled = running.catch(() => undefined);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(killed); assert.equal(left, true); await running;
    assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { controller.abort(); release.resolve(); await settled; await fs.destroy(); }
});
