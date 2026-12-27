import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('trap listings retain signal order, explicit duplicates and ignored actions across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { command: 'trap', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap --', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap -p TERM USR1 TERM EXIT', output: "trap -- '' SIGTERM\ntrap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap -pp -- 0 10 SIGTERM', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap -p 00 010 015', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap -p missing USR1', output: "trap -- ':' SIGUSR1\n", status: 1 },
  ];
  try {
    for (const fixture of fixtures) {
      const source = "trap ':' USR1; trap '' TERM; " + fixture.command;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status ?? 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.command);
    }
  } finally { await fs.destroy(); }
});

test('child trap listings preserve inherited handlers until the first attempted mutation', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { command: 'trap -p; (trap -p); trap : USR2; trap -p; (trap -p)', output: ("trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n").repeat(2) + ("trap -- ':' SIGUSR2\ntrap -- '' SIGTERM\n").repeat(2) },
    { command: 'trap : invalid; trap -p', output: "trap -- '' SIGTERM\n" },
    { command: 'trap bad; trap -p', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap -p invalid; trap -p', output: "trap -- ':' SIGUSR1\ntrap -- '' SIGTERM\n" },
    { command: 'trap - USR2; trap -p', output: "trap -- '' SIGTERM\n" },
  ];
  try {
    for (const fixture of fixtures) {
      const source = "trap ':' USR1; trap '' TERM; (" + fixture.command + ')';
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.command);
    }
  } finally { await fs.destroy(); }
});

test('inherited trap display state never reactivates a parent handler in a child', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'record parent' USR1; (trap -p; : marker); record "$?"`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'marker') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['138']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "trap -- 'record parent' SIGUSR1\n");
  } finally { await fs.destroy(); }
});

test('trap actions retain literal quote, newline and raw bytes in reusable output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap "left'right"$'\\377\\n' USR1; saved=$(trap -p); trap - USR1; eval "$saved"; trap -p`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const encoder = new TextEncoder();
    assert.deepEqual([...execution.result.stdout], [...encoder.encode("trap -- 'left'\\''right"), 255, ...encoder.encode("\n' SIGUSR1\n")]);
  } finally { await fs.destroy(); }
});

test('trap installation and reset pause before each operand without repeating completed mutations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'trap : USR1 USR2; trap 10 12; trap : TERM; trap TERM; trap -p';
  let execution = new DurableExecution(source, { fs, commands });
  const signals: unknown[] = [];
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-trap-change') {
        signals.push(event.signal);
        if (signals.length === 2) assert.ok(JSON.parse(execution.snapshot()).traps.USR1);
        if (signals.length === 4) assert.equal(JSON.parse(execution.snapshot()).traps.USR1, undefined);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(signals, ['USR1', 'USR2', '10', '12', 'TERM', 'TERM']);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('trap listings stream inherited definitions through bounded pipes and early readers', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap : USR1; trap -p | while IFS= read -r line; do declare -p line; done; set -o pipefail; trap -p | read -n 1 byte`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let count = 0; count < 900 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- line="trap -- \':\' SIGUSR1"\n');
  } finally { await fs.destroy(); }
});

test('trap snapshots validate option ownership, inherited sources and listing cursors before output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'trap : USR1 USR2; (trap -p)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let checkpoint = '';
    for (let count = 0; count < 150; count++) {
      if ((await execution.step()).kind === 'before-trap-list') { checkpoint = execution.snapshot(); break; }
    }
    assert.ok(checkpoint);
    for (const mutation of ['action', 'cursor', 'order', 'name', 'args', 'phase', 'source', 'inherited', 'version']) {
      const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
      if (mutation === 'action') frame.action = '-';
      if (mutation === 'cursor') frame.index = frame.names.length;
      if (mutation === 'order') frame.names.reverse();
      if (mutation === 'name') frame.names[0] = 'SIGUSR1';
      if (mutation === 'args') frame.args.push('USR1');
      if (mutation === 'phase') frame.phase = 'listing';
      if (mutation === 'source') state.inheritedTraps.USR1.script = 999;
      if (mutation === 'inherited') delete state.inheritedTraps;
      if (mutation === 'version') state.version = 76;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: JSON.parse(checkpoint).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
    assert.equal(restored.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('live trap installation resumes at its next operand after a signal changes an already installed handler', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  const source = `trap 'trap new USR1' USR2; trap old USR1 USR2; trap -p`;
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-trap-change' && event.action === 'old' && event.signal === 'USR2') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(JSON.parse(checkpoint).traps.USR1.source, 'old');
    for (const mutation of ['action', 'cursor', 'names']) {
      const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
      if (mutation === 'action') frame.action = null;
      if (mutation === 'cursor') frame.index = 1;
      if (mutation === 'names') frame.names = ['USR1', 'USR2'];
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    restored.deliverSignal('USR2'); await restored.run();
    assert.equal(new TextDecoder().decode(restored.result.stdout), "trap -- 'new' SIGUSR1\ntrap -- 'old' SIGUSR2\n");
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test('sourced trap definitions retain captured source and file output across restore and descriptor failures', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/handlers', new TextEncoder().encode("trap ': retained' USR1"));
  const source = 'source /handlers; { trap -p; trap -p >&-; } >/listing';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/handlers', new TextEncoder().encode('exit 77'));
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/listing')), "trap -- ': retained' SIGUSR1\n");
    assert.match(new TextDecoder().decode(execution.result.stderr), /trap: write error: bad file descriptor/);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
