import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type InvocationContinuation, type InvocationHandle } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of [
  'exec {fd}< <(:); wait "$!"; exchange "$fd"; exec {fd}<&-',
  'exec {fd}> >(:); wait "$!"; exchange "$fd"; exec {fd}>&-',
]) test('command pipe opens own both directions independently of inherited access: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'exchange', execute: async context => {
    calls++;
    const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
    try {
      assert.equal(await context.fs.write!(file.ino, file.fh, 0n, Uint8Array.of(65)), 1);
      assert.deepEqual([...await context.fs.read(file.ino, file.fh, 0n, 1)], [65]);
    } finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    const events = new Set<string>();
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      events.add((await execution.step()).kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(execution.result.exitCode, 0);
    for (const kind of ['before-command-open', 'after-command-open', 'before-command-close', 'after-command-close']) assert.ok(events.has(kind), kind);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.equal(state.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('closing the last command-owned writer lets an inherited reader observe EOF', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'writer', execute: async context => {
    calls++; const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'w' });
    try { await context.fs.write!(file.ino, file.fh, 0n, Uint8Array.of(65)); }
    finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  const source = 'exec {r}< <(:); wait "$!"; writer "$r"; read -N1 -u"$r" value; read -u"$r" rest; status=$?; exec {r}<&-; declare -p value status';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- value="A"\ndeclare -- status="1"\n');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

for (const boundary of ['before-command-open', 'after-command-open', 'before-command-write', 'after-command-write', 'before-command-read', 'after-command-read', 'before-command-close', 'after-command-close']) {
  test('explicit recovery retains completed pipe opens and effects at ' + boundary, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let calls = 0;
    const commands = new CommandRegistry([{ name: 'exchange', execute: async context => {
      calls++; const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
      try {
        await context.fs.write!(file.ino, file.fh, 0n, Uint8Array.of(65));
        await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 1));
      } finally { await file.release(); }
      return { exitCode: 0 };
    } }]);
    const source = 'exec {r}< <(:); wait "$!"; exchange "$r"; exec {r}<&-';
    const original = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxPipelineBytes: 1 } });
    try {
      let saved = '';
      for (let steps = 0; steps < 150; steps++) {
        const event = await original.step();
        if (event.kind === boundary) { saved = original.snapshot(); break; }
      }
      assert.ok(saved); assert.equal(calls, 1);
      const state = JSON.parse(saved) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'simple' && frame.invocation)!;
      assert.equal(frame.kind, 'simple');
      const receipt = frame.invocation!.checkpoint;
      assert.throws(() => DurableExecution.restore(source, saved, { fs, commands }), /Missing or incompatible invocation/);
      const recovery: InvocationContinuation = async (context, pending, handles) => {
        let handle: InvocationHandle | undefined = handles[0], completed = receipt.completed;
        for (const operation of pending) {
          const result = await operation.result;
          if (operation.request.kind === 'open') { assert.ok(result && 'close' in result); handle = result; }
          if (operation.request.kind === 'read') assert.deepEqual(result, Uint8Array.of(65));
          completed++;
        }
        if (completed < 5) { assert.ok(handle); assert.deepEqual(await handle.read(0), new Uint8Array()); }
        if (completed < 2) { assert.ok(handle); await handle.write(Uint8Array.of(65)); }
        if (completed < 3) { assert.ok(handle); assert.deepEqual(await handle.read(1), Uint8Array.of(65)); }
        // This workflow knows its output byte. Completed reads and writes are not replayed.
        if (completed < 4) await context.stdout.write(Uint8Array.of(65));
        if (completed < 5) { assert.ok(handle); await handle.close(); }
        return { exitCode: 0 };
      };
      controller.abort(new Error('old process lost'));
      await assert.rejects(original.step(), /old process lost/);
      let execution = DurableExecution.restore(source, saved, { fs, commands, recoveries: new Map([[frame.invocation!.id, recovery]]) });
      for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual([...execution.result.stdout], [65]);
      const finished = JSON.parse(execution.snapshot()) as Snapshot;
      assert.equal(finished.outputBytes, 2); assert.equal(finished.inputBytes, 1);
      assert.equal(finished.pendingOperations, 0); assert.deepEqual(finished.pipes, {});
    } finally { controller.abort(); await fs.destroy(); }
  });
}

test('a full handle budget still admits close and reuses the released reservation', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'opens', execute: async context => {
    calls++;
    for (let index = 0; index < 3; index++) {
      const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
      await file.release();
    }
    return { exitCode: 0 };
  } }]);
  const source = 'exec {r}< <(:); wait "$!"; opens "$r"; exec {r}<&-';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPendingOperations: 1 } });
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('snapshot validation rejects forged pipe handles before recovery runs', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'exchange', execute: async context => {
    calls++; const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
    try { await context.fs.read(file.ino, file.fh, 0n, 1); } finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  const source = 'exec {r}< <(:); wait "$!"; exchange "$r"';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let saved = '';
    for (let steps = 0; steps < 100; steps++) {
      if ((await execution.step()).kind === 'before-command-read') { saved = execution.snapshot(); break; }
    }
    assert.ok(saved);
    for (const mutate of [
      (state: Snapshot) => { state.pendingOperations--; },
      (state: Snapshot) => { Object.values(state.pipes)[0]!.readers--; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple'); frame.invocation!.checkpoint.handles[0]!.fd = 1; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple'); frame.invocation!.checkpoint.handles[0]!.id = frame.invocation!.checkpoint.issued; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple'); frame.invocation!.checkpoint.handles.push({ ...frame.invocation!.checkpoint.handles[0]! }); },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple'); const request = frame.invocation!.checkpoint.requests[0]!; assert.equal(request.kind, 'read'); request.handle = 999; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple'); const request = frame.invocation!.checkpoint.requests[0]!; assert.equal(request.kind, 'read'); request.fd = 0; },
    ]) {
      const state = JSON.parse(saved) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
    }
    assert.equal(calls, 1);
  } finally {
    controller.abort(new Error('validation finished')); await assert.rejects(execution.step(), /validation finished/); await fs.destroy();
  }
});

test('simultaneous read and write on a recovered duplex handle make progress', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'exchange', execute: async context => {
    calls++; await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
    return new Promise((_resolve, reject) => context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }));
  } }]);
  const source = 'exec {r}< <(:); wait "$!"; exchange "$r"; exec {r}<&-';
  const original = new DurableExecution(source, { fs, commands, signal: controller.signal, limits: { maxPipelineBytes: 1 } });
  try {
    let saved = '';
    for (let steps = 0; steps < 100; steps++) if ((await original.step()).kind === 'after-command-open') { saved = original.snapshot(); break; }
    assert.ok(saved);
    const state = JSON.parse(saved) as Snapshot, frame = state.frames.at(-1)!; assert.equal(frame.kind, 'simple');
    const recovery: InvocationContinuation = async (_context, pending, handles) => {
      assert.equal(pending.length, 0); const handle = handles[0]!;
      const read = handle.read(1), write = handle.write(Uint8Array.of(65));
      const close = handle.close();
      await assert.rejects(handle.write(Uint8Array.of(66)), { code: 'EBADF' });
      const [bytes] = await Promise.all([read, write, close]); assert.deepEqual(bytes, Uint8Array.of(65));
      return { exitCode: 0 };
    };
    controller.abort(new Error('old process lost')); await assert.rejects(original.step(), /old process lost/);
    let execution = DurableExecution.restore(source, saved, { fs, commands, recoveries: new Map([[frame.invocation!.id, recovery]]) });
    let checked = false;
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), checkpoint = execution.snapshot();
      if (event.kind === 'before-command-read') {
        const forged = JSON.parse(checkpoint) as Snapshot, current = forged.frames.at(-1)!; assert.equal(current.kind, 'simple');
        const receipt = current.invocation!.checkpoint;
        const read = receipt.requests.find(request => request.kind === 'read')!;
        assert.ok(receipt.requests.some(request => request.kind === 'close'));
        const previous = read.id;
        read.id = receipt.issued++; receipt.completed++;
        current.invocation!.announced = current.invocation!.announced.map(id => id === previous ? read.id : id);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands, recoveries: new Map([[current.invocation!.id, () => ({ exitCode: 0 })]]) }), /Invalid durable shell snapshot/);
        checked = true;
      }
      execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1); assert.ok(checked);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { controller.abort(); await fs.destroy(); }
});

for (const recovered of [false, true]) test('TERM retires independently opened pipe handles during unwind: ' + recovered, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let calls = 0, continuations = 0;
  const commands = new CommandRegistry([{ name: 'hold', execute: async context => {
    calls++; const file = await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r', access: 'readwrite' });
    try { await context.fs.read(file.ino, file.fh, 0n, 1); } finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  const source = 'exec {r}< <(:); wait "$!"; hold "$r" & wait "$!"; status=$?; exec {r}<&-; declare -p status';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal }); let delivered = false;
  try {
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), saved = execution.snapshot();
      if (event.kind === 'before-command-read' && !delivered) {
        assert.ok(event.task); delivered = true;
        if (recovered) {
          const state = JSON.parse(saved) as Snapshot, frame = state.tasks[event.task]!.frames.at(-1)!; assert.equal(frame.kind, 'simple');
          controller.abort(new Error('old process lost')); await assert.rejects(execution.step(), /old process lost/);
          execution = DurableExecution.restore(source, saved, { fs, commands, recoveries: new Map([[frame.invocation!.id, () => { continuations++; return { exitCode: 0 }; }]]) });
        }
        execution.deliverSignal('TERM', event.task);
      } else if (!recovered || !delivered) execution = DurableExecution.restore(source, saved, { fs, commands, invocations: execution.invocations, signal: controller.signal, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(continuations, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- status="143"\n');
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.deepEqual(state.pipes, {}); assert.equal(state.pendingOperations, 0); assert.ok(await fs.getattr(fs.root));
  } finally { controller.abort(); await fs.destroy(); }
});

test('opening another handle cannot bypass the pending operation budget', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'opens', execute: async context => {
    await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r' });
    try { await openFuseFile(context.fs, '/dev/fd/' + context.args[0], { flag: 'r' }); } catch { /* A command cannot swallow the host budget failure. */ }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('exec {r}< <(:); wait "$!"; opens "$r"', { fs, commands, limits: { maxPendingOperations: 1 } });
    await assert.rejects(execution.run(), /Pending command IO limit exceeded/);
    assert.equal(execution.invocations.size, 0); assert.ok(await fs.getattr(fs.root));
  } finally { await fs.destroy(); }
});

test('inherited duplex stdin and stdout can make progress concurrently', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'exchange', execute: async context => {
    calls++;
    const input = context.stdin![Symbol.asyncIterator]();
    try {
      const [read] = await Promise.all([input.next(), context.stdout.write(Uint8Array.of(65))]);
      assert.deepEqual(read, { value: Uint8Array.of(65), done: false });
    } finally { await input.return?.(); }
    return { exitCode: 0 };
  } }]);
  const source = 'exchange 0<> <(:) 1>&0';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});
