import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, openFuseFile } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const catalogue = Uint8Array.from(Buffer.from('3hIElQAAAAAGAAAAHAAAAEwAAAAAAAAAAAAAAAAAAAB8AAAACwAAAH0AAAAGAAAAiQAAAAYAAACQAAAABgAAAJcAAAAGAAAAngAAADgAAAClAAAACgAAAN4AAAASAAAA6QAAAAQAAAD8AAAAAwAAAAEBAAAKAAAABQEAAABIZWxsbyAkbmFtZQBlZmZlY3QAZXNjYXBlAHF1b3RlZABzaW1wbGUAQ29udGVudC1UeXBlOiB0ZXh0L3BsYWluOyBjaGFyc2V0PVVURi04Ckxhbmd1YWdlOiBlbl9VUwoASG9sYSAkbmFtZQAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgBhImIAdHJhbnNsYXRlZAA=', 'base64'));
const env = { LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale' };

for (const streamed of [false, true]) test(`catalogue loading acknowledges pause while a read is pending, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const read = fs.read.bind(fs); let reads = 0;
  fs.read = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return read(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(streamed ? 'source /dev/stdin' : 'record $"simple"', { fs, commands, env, stdin: new TextEncoder().encode('record $"simple"\n') });
  const running = execution.run();
  try {
    await started.promise;
    let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) response.resolve();
    await pausing;
    const snapshot = execution.snapshot(); response.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot);
    execution.resume(); await running;
    assert.deepEqual(calls, [['translated']]); assert.equal(reads, 2);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const boundary of ['before-file-read', 'file-read-started', 'after-file-read'] as const) test(`catalogue loading reconciles a detached read at ${boundary}`, async () => {
  const fs = createMemoryFuseFileSystem(), restoredFs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  await writeFuseFile(restoredFs, '/retained', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record $"simple"', execution = new DurableExecution(source, { fs, commands, env });
  let reads = 0, recovered = 0;
  restoredFs.read = async (_ino, _fh, position) => { reads++; assert.equal(position, BigInt(catalogue.length)); return new Uint8Array(); };
  try {
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === boundary) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const loading = state.frames.find((frame: { catalogue?: unknown }) => frame.catalogue).catalogue;
    const request = state.descriptions[loading.descriptor].read;
    const files = new Map([[loading.descriptor, { fs: restoredFs, file: await openFuseFile(restoredFs, '/retained', { flag: 'r' }) }]]);
    if (boundary === 'file-read-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files }), /Missing file read recovery/);
    const restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files,
      ...(boundary === 'after-file-read' ? {} : { fileReadRecoveries: new Map([[request.id, () => { recovered++; return catalogue; }]]) }),
    });
    assert.equal(recovered, 0); await restored.run();
    assert.deepEqual(calls, [['translated']]); assert.equal(reads, 1);
    assert.equal(recovered, boundary === 'after-file-read' ? 0 : 1); assert.equal(restored.files.size, 0);
    for (const binding of execution.files.values()) await binding.file.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

for (const stage of ['read', 'release', 'invalid'] as const) test(`catalogue loading retains fatal ${stage} behavior and closes once`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const reason = new FsError('EIO'), release = fs.release.bind(fs); let releases = 0;
  fs.release = async (...args) => { releases++; await release(...args); if (stage === 'release') throw reason; };
  if (stage === 'read') fs.read = async () => { throw reason; };
  if (stage === 'invalid') fs.read = async () => [] as unknown as Uint8Array;
  const execution = new DurableExecution('record $"simple"', { fs, commands: new CommandRegistry(), env });
  try {
    await assert.rejects(execution.run(), error => stage === 'invalid' ? error instanceof FsError : error === reason);
    assert.equal(releases, 1); assert.equal(execution.files.size, 0); assert.equal(execution.executionState, 'failed');
  } finally { await fs.destroy(); }
});

for (const child of ['(record child) &', 'record child | :', 'source <(record child)', 'coproc { record child; }; wait']) test(`catalogue reads retain their owner when a signal launches ${child}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap '${child}' USR1\nrecord $"simple"\nwait`;
  let execution = new DurableExecution(source, { fs, commands, env }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'file-read-started') { execution.deliverSignal('USR1', '0'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(calls.toSorted(), [['child'], ['translated']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`catalogue loading cancels its backend on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const controller = new AbortController(), reason = new Error('stop translation');
  const release = fs.release.bind(fs); let releases = 0, cancelled = 0;
  fs.release = async (...args) => { releases++; return release(...args); };
  fs.read = async (_ino, _fh, _offset, _size, options) => new Promise<Uint8Array>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution('record $"simple"', { fs, commands: new CommandRegistry(), env, signal: controller.signal });
  try {
    for (let count = 0; count < 20; count++) if ((await execution.step()).kind === 'file-read-started') break;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`catalogue loading rejects forged ownership and progress, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"', commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands, env, stdin: new TextEncoder().encode('record $"simple"\n') });
  try {
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['descriptor', 'position', 'bytes', 'phase', 'retained', 'candidate', 'language']) {
      const bad = JSON.parse(snapshot), frame = bad.frames.find((frame: { catalogue?: unknown; stream?: unknown }) => streamed ? frame.stream : frame.catalogue);
      const request = streamed ? frame.stream.translationRequest : frame, loading = request.catalogue;
      if (mutation === 'descriptor') loading.descriptor = 'stdin';
      else if (mutation === 'position') bad.descriptions[loading.descriptor].position = '1';
      else if (mutation === 'bytes') loading.bytes = [65];
      else if (mutation === 'phase') loading.phase = 'release';
      else if (mutation === 'retained') bad.retained = [];
      else if (mutation === 'language') (streamed ? frame.stream.translation : bad.rootTranslation).language = 'C';
      else request[streamed ? 'index' : 'translating'] = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/, mutation);
    }
    assert.equal(execution.snapshot(), snapshot); await execution.run();
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`catalogue loading restores each read and close boundary, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const calls: string[][] = [], events: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"';
  const read = fs.read.bind(fs), release = fs.release.bind(fs); let reads = 0, releases = 0;
  fs.read = (...args) => { reads++; return read(...args); };
  fs.release = (...args) => { releases++; return release(...args); };
  let execution = new DurableExecution(source, { fs, commands, env, stdin: new TextEncoder().encode('record $"simple"\n') });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      events.push((await execution.step()).kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['translated']]);
    assert.equal(reads, 2); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, catalogue.length + (streamed ? 17 : 0));
    for (const kind of ['before-file-read', 'file-read-started', 'after-file-read', 'before-close']) assert.ok(events.includes(kind), kind);
  } finally { await fs.destroy(); }
});
