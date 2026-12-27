import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const stopped of [['left', 'right'], ['left'], ['right']]) test('a stopped foreground pipeline becomes a resumable job: ' + stopped.join('/'), async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[][] = [], seen = new Set<string>();
  let calls = 0;
  const commands = new CommandRegistry([
    ...['left', 'right'].map((name, index) => ({ name, execute: () => { calls++; return { exitCode: 7 + index }; } })),
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; left | right; record stopped "$?" "$!"; fg; record done "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = (async () => {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && stopped.includes(String(event.args[0])) && !seen.has(String(event.args[0]))) {
        seen.add(String(event.args[0])); execution.deliverSignal('STOP', event.task);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  })();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(execution.executionState, 'finished'); await running;
    assert.deepEqual(rows, [['stopped', stopped.includes('left') ? '147' : '135', ''], ['done', '8']]);
    assert.equal(calls, 2);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

for (const fixture of [
  { source: 'set -m; ! left | right; record "$?"; fg; record "$?"', right: 8, rows: [['0'], ['8']], output: 'left | right\n' },
  { source: 'set -m -o pipefail; left | right; record "$?"; set +o pipefail; fg; record "$?"', right: 0, rows: [['147'], ['7']], output: 'left | right\n' },
  { source: 'set -m; : && left | right && record bad; record "$?"; jobs; bg; wait %1; record "$?"', right: 8, rows: [['147'], ['8']], output: '[1]+  Stopped                 left | right\n[1]+ left | right &\n' },
]) test('foreground pipeline retains command selection and status rules: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let stopped = false, calls = 0;
  const commands = new CommandRegistry([
    { name: 'left', execute: () => { calls++; return { exitCode: 7 }; } },
    { name: 'right', execute: () => { calls++; return { exitCode: fixture.right }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'left') { stopped = true; execution.deliverSignal('STOP', event.task); }
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, fixture.rows); assert.equal(calls, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) test('terminating a foreground pipeline owner cancels its stages across restore: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), releases: (() => void)[] = [], rows: string[][] = [];
  let calls = 0, aborted = 0, sent = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
      context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
      await release.promise; return { exitCode: 7 };
    } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'saved=$(record root "$?")\' EXIT; set -m; gate | gate';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (!sent && calls === 2) { sent = true; execution.deliverSignal(signal, '0'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.equal(aborted, 2);
    assert.equal(execution.result.exitCode, signal === 'KILL' ? 137 : 143);
    assert.deepEqual(rows, signal === 'KILL' ? [] : [['root', '143']]);
  } finally { for (const release of releases) release(); await fs.destroy(); }
});

test('monitor mode retains streaming backpressure and early reader closure', async () => {
  const fs = createMemoryFuseFileSystem(); let launched = 0, closed = false;
  const commands = new CommandRegistry([
    { name: 'yes', execute: async context => {
      launched++;
      try { while (true) await context.stdout.write(Uint8Array.of(120, 10)); }
      catch (reason) { assert.ok(reason instanceof Error && 'code' in reason); assert.equal(reason.code, 'EPIPE'); closed = true; return { exitCode: 141 }; }
    } },
    { name: 'head', execute: async context => {
      launched++;
      for await (const bytes of context.stdin) for (const byte of bytes) {
        await context.stdout.write(Uint8Array.of(byte)); if (byte === 10) return { exitCode: 0 };
      }
      return { exitCode: 0 };
    } },
  ]);
  const source = 'set -m; yes | head';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(launched, 2); assert.equal(closed, true);
    assert.equal(execution.result.exitCode, 0); assert.equal(new TextDecoder().decode(execution.result.stdout), 'x\n');
  } finally { await fs.destroy(); }
});

for (const prefix of ['set -m;', 'set -m -e;', 'set -m; f(){', 'set -m; saved=$(set -m;']) test('completed monitored pipelines retain shell flow: ' + prefix, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'left', execute: () => ({ exitCode: 7 }) },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = prefix + ' ! left | right; record "$?";' + (prefix.includes('f(){') ? ' }; f' : prefix.includes('$(') ? ' )' : '');
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0']]); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('foreground pipeline snapshots reject forged ownership and selected command positions', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } }]);
  const source = 'set -m; : && gate | gate';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      const event = await execution.step(); if (event.kind !== 'foreground-started') continue;
      const checkpoint = execution.snapshot();
      for (const mutation of ['selected', 'phase', 'cancelling', 'job-command', 'launch']) {
        const saved = JSON.parse(checkpoint) as import('./machine.js').Snapshot;
        const frame = saved.frames.at(-1)!; assert.equal(frame.kind, 'foreground-wait');
        if (frame.kind !== 'foreground-wait') throw new Error('Missing foreground owner');
        if (mutation === 'selected') frame.selected = saved.jobs[0]!.processes![0]!.id;
        if (mutation === 'phase') Object.assign(frame, { phase: 'select' });
        if (mutation === 'cancelling') frame.cancelling = true;
        if (mutation === 'job-command') saved.jobs[0]!.command = 0;
        if (mutation === 'launch') { const task = saved.tasks[frame.selected]!; Object.assign(task.frames[task.scope]!, { foreground: false }); }
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
      }
      release.resolve(); await execution.run(); return;
    }
    assert.fail('Missing foreground launch');
  } finally { release.resolve(); await fs.destroy(); }
});

test('foreground pipeline promotion preserves the preceding background parameter', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let stopped = false;
  const commands = new CommandRegistry([
    ...['prior', 'left', 'right'].map(name => ({ name, execute: () => ({ exitCode: name === 'right' ? 8 : 0 }) })),
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; prior & saved=$!; left | right; record "$saved" "$!"; fg; record "$?" "$saved" "$!"; wait "$saved"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'left') { stopped = true; execution.deliverSignal('STOP', event.task); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [["3","3"],["8","3","3"]]);
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('job display uses the selected AST command despite unrelated snapshot properties', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(['left', 'right'].map(name => ({ name, execute: () => ({ exitCode: 0 }) })));
  const source = 'set -m; left | right; jobs; fg';
  let execution = new DurableExecution(source, { fs, commands }), stopped = false, changed = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'left') { stopped = true; execution.deliverSignal('STOP', event.task); }
      const saved = JSON.parse(execution.snapshot()) as import('./machine.js').Snapshot;
      if (!changed && event.kind === 'foreground-leave') { changed = true; Object.assign(saved.jobs[0]!, { name: 'forged', body: 999 }); }
      execution = DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(changed, true); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Stopped                 left | right\nleft | right\n');
  } finally { await fs.destroy(); }
});
