import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding } from './index.js';

for (const command of ['left', '! left', '(left)', '! (left)']) test('stopped foreground commands remain resumable jobs: ' + command, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [];
  let calls = 0, stopped = false;
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { calls++; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; ' + command + '; record stopped "$?" "$!"; fg; record done "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = (async () => {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-invocation') { stopped = true; execution.deliverSignal('STOP', event.task); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(execution.executionState, 'finished'); await running;
    assert.deepEqual(rows, [['stopped', command.startsWith('!') ? '0' : '147', ''], ['done', '7']]); assert.equal(calls, 1);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('stopped commands retain prefix values and open output after their function returns', async () => {
  const fs = createMemoryFuseFileSystem(), files = new Map<string, FileBinding>(), rows: string[][] = [];
  let calls = 0, stopped = false;
  const commands = new CommandRegistry([
    { name: 'left', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode(context.env.V)); return { exitCode: 7 }; } },
    { name: 'mutate', execute: async () => { await renameFusePath(fs, '/target', '/moved'); await writeFuseFile(fs, '/target', new TextEncoder().encode('replacement')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'v=outer; f(){ local v=inner; V=$v left > /target; record after "$?" "$v"; }; set -m; f; mutate; fg; record final "$v"';
  await writeFuseFile(fs, '/target', new TextEncoder().encode('old'));
  let execution = new DurableExecution(source, { fs, commands, files });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-invocation') { stopped = true; execution.deliverSignal('STOP', event.task); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.deepEqual(rows, [['after', '147', 'inner'], ['final', 'outer']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'inner');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/target')), 'replacement'); assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) test('foreground command cancellation retains a direct root EXIT handler: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  let calls = 0, aborted = 0, sent = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { calls++; context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true }); await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'record cleanup "$?"\' EXIT; set -m; gate';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); if (!sent && calls === 1) { sent = true; execution.deliverSignal(signal, '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.equal(aborted, 1);
    assert.deepEqual(rows, signal === 'TERM' ? [['cleanup', '143']] : []);
    assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
  } finally { release.resolve(); await fs.destroy(); }
});

test('stopping a running foreground invocation retains it through fg and restore', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  let calls = 0, stopped = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; gate; record ready "$?"; fg; record done "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'command-started') { stopped = true; execution.deliverSignal('STOP', event.task); }
      if (event.kind === 'foreground-enter') release.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.deepEqual(rows, [['ready', '147'], ['done', '7']]);
  } finally { release.resolve(); await fs.destroy(); }
});

test('KILL interrupts a foreground command started by root TERM cleanup', async () => {
  const fs = createMemoryFuseFileSystem(), releases: (() => void)[] = [];
  let calls = 0, aborted = 0, terminated = false, killed = false;
  const commands = new CommandRegistry(['gate', 'cleanup'].map(name => ({ name, execute: async context => {
    calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
    context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 0 };
  } })));
  const source = 'trap cleanup EXIT; set -m; gate';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (!terminated && calls === 1) { terminated = true; execution.deliverSignal('TERM', '0'); }
      if (!killed && calls === 2) { killed = true; execution.deliverSignal('KILL', '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(killed, true); assert.equal(calls, 2); assert.equal(aborted, 2); assert.equal(execution.result.exitCode, 137);
  } finally { for (const release of releases) release(); await fs.destroy(); }
});
