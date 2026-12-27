import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('set resumes its selected option without replaying an earlier change after a signal', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set +f' USR1; set -fu; shopt -po noglob nounset";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-shell-option' && event.name === 'nounset') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set +o noglob\nset -o nounset\n');
  } finally { await fs.destroy(); }
});

test('set retains its expanded positional arguments when a handler changes the old ones', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set -- changed' USR1; set -- old; set -- \"$@\" next";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-positional-assignment' && event.args.length === 2) { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.deepEqual(JSON.parse(execution.snapshot()).positional, ['old', 'next']);
  } finally { await fs.destroy(); }
});

test('set queries the current option at its listing boundary without repeating completed rows', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'set -f' USR1; set +o";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-shell-option' && event.name === 'noglob') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'set +o allexport\nset -o braceexpand\nset +o errexit\nset +o errtrace\nset +o functrace\nset +o monitor\nset +o noclobber\nset -o noglob\nset +o notify\nset +o nounset\nset +o physical\nset +o pipefail\n');
  } finally { await fs.destroy(); }
});

test('set listings keep their output cursor under backpressure and early reader closure', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set +o | while read name flag option; do record "$name" "$flag" "$option"; done; set -o pipefail; set +o | read -n 1 byte';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1800 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.deepEqual(rows, [['set', '+o', 'allexport'], ['set', '-o', 'braceexpand'], ['set', '+o', 'errexit'], ['set', '+o', 'errtrace'], ['set', '+o', 'functrace'], ['set', '+o', 'monitor'], ['set', '+o', 'noclobber'], ['set', '+o', 'noglob'], ['set', '+o', 'notify'], ['set', '+o', 'nounset'], ['set', '+o', 'physical'], ['set', '+o', 'pipefail']]);
  } finally { await fs.destroy(); }
});

test('a live set pause preserves command and work ceilings before the next mutation', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), reached = Promise.withResolvers<void>();
  const source = 'set -fu -- one';
  const execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-shell-option' && event.name === 'nounset') { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot) as Snapshot;
    assert.equal(state.noglob, true); assert.equal(state.nounset, false); assert.equal(state.commands, 1);
    const limited = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(limited.step(), /Pattern work limit/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 100 } });
    assert.equal((await restored.run()).exitCode, 0);
    assert.equal(JSON.parse(restored.snapshot()).limits.maxCommands, 1);
    assert.equal(JSON.parse(restored.snapshot()).commands, 1);
    execution.resume(); assert.equal((await running).exitCode, 0);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running.catch(() => {}); await fs.destroy(); }
});

test('set snapshot validation rejects altered actions, cursor, status and positional values', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -fu -- one';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-shell-option') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['name', 'enabled', 'index', 'status', 'phase', 'positional', 'kind', 'missing', 'args', 'version']) {
      const saved = JSON.parse(snapshot), frame = saved.frames.at(-1);
      assert.equal(frame.kind, 'set');
      if (mutation === 'name') frame.actions[0].name = 'pipefail';
      if (mutation === 'enabled') frame.actions[0].enabled = false;
      if (mutation === 'index') frame.index = frame.actions.length;
      if (mutation === 'status') frame.status = 2;
      if (mutation === 'phase') frame.phase = 'finish';
      if (mutation === 'positional') frame.actions[2].values[0] = 'forged';
      if (mutation === 'kind') frame.actions[0].kind = 'listing';
      if (mutation === 'missing') frame.actions.pop();
      if (mutation === 'args') frame.args[0] = 'other';
      if (mutation === 'version') saved.version = 94;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('set preserves byte arguments and rejects byte flags before any option mutation', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const encode = (source: string) => new TextEncoder().encode(source);
  const cases = [
    { source: new Uint8Array([...encode("set -f '-"), 255, ...encode("'; shopt -po noglob")]), output: 'set +o noglob\n', diagnostic: [255] },
    { source: new Uint8Array([...encode("set -- '"), 255, ...encode("' plain")]), positional: [[255], 'plain'] },
    { source: new Uint8Array([...encode("set -f -o '"), 255, ...encode("'; shopt -po noglob")]), output: 'set -o noglob\n', diagnostic: [255] },
  ];
  try {
    for (const fixture of cases) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      if (fixture.output) assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      if (fixture.positional) assert.deepEqual(JSON.parse(execution.snapshot()).positional, fixture.positional);
      if (fixture.diagnostic) assert.ok(execution.result.stderr.includes(255));
    }
  } finally { await fs.destroy(); }
});
