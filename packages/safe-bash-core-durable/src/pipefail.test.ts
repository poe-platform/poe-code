import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("pipefail retains the rightmost failure independently from each stage's incoming status", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'status', execute: context => ({ exitCode: Number(context.args[0]) }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -o pipefail; status 3 | status 5 | :; record "$?"; status 5 | status 3 | :; record "$?"; status 7; { record "$?"; status 5; } | { record "$?"; :; }; record "$?"; ! status 3 | :; record "$?"; ! : | :; record "$?"; set +o pipefail; status 3 | :; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 210; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['5'], ['3'], ['7'], ['7'], ['5'], ['0'], ['1'], ['0']]);
  } finally { await fs.destroy(); }
});

test("pipefail changes in child scopes stay isolated and substitutions inherit the option", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 4 }) },
    { name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const source = `set -o pipefail; fail | set +o pipefail; record "$?"; fail | :; record "$?"; x=$(fail | :); record "$?"; (set +o pipefail; fail | :; record "$?"); fail | :; record "$?"; f() { set +o pipefail; }; f; fail | :; record "$?"; eval 'set -o pipefail'; { fail | :; } | :; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 240; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['4', '4', '4', '0', '4', '0', '4']);
  } finally { await fs.destroy(); }
});

test("pipeline option selection survives signal changes before and between stage installations", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 6 }) },
    { name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  try {
    for (const enabled of [false, true]) for (const boundary of ['before-command', 'first-stage', 'second-stage']) {
      rows.length = 0;
      const source = `set ${enabled ? '-' : '+'}o pipefail; trap 'set ${enabled ? '+' : '-'}o pipefail' USR1; fail | :; record "$?"; fail | :; record "$?"`;
      const offset = source.indexOf('fail |');
      let execution = new DurableExecution(source, { commands, fs });
      let signalled = false;
      for (let count = 0; count < 130; count++) {
        const event = await execution.step();
        if (!signalled && 'offset' in event && event.offset === offset && (boundary === 'before-command' ? event.kind === 'before-command'
          : event.kind === 'pipeline-stage-enter' && event.index === (boundary === 'first-stage' ? 0 : 1))) {
          execution.deliverSignal('USR1'); signalled = true;
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.ok(signalled);
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [boundary === 'before-command' ? enabled ? '0' : '6' : enabled ? '6' : '0', enabled ? '0' : '6'], boundary);
    }
  } finally { await fs.destroy(); }
});

test("pipefail combines with errexit, conditions and negation through EXIT cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: async context => { rows.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const source = `set -eo pipefail; if fail | :; then record wrong; else record chosen; fi; ! fail | :; { trap 'record "$?"' EXIT; fail | :; record wrong; } >/out`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 7);
    assert.deepEqual(rows, ['chosen', '7']);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'chosen7');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("stage EXIT handlers and redirection failures contribute their completed stage status", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = `set -o pipefail; { trap 'exit 8' EXIT; exit 3; } | :; record "$?"; : </missing | :; record "$?"; ! { trap 'exit 0' EXIT; exit 3; } | :; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['8', '1', '1']);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("pipeline result checkpoints reject malformed options and do not reset command budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  let failures = 0;
  const commands = new CommandRegistry([{ name: 'fail', execute: () => { failures++; return { exitCode: 5 }; } }]);
  const source = 'set -o pipefail; fail | :';
  const execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 3 } });
  try {
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      if (event.kind === 'pipeline-stage-enter' && event.index === 1) break;
    }
    const snapshot = execution.snapshot();
    for (const mutation of ['option', 'selected', 'status', 'saved']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'pipeline-join')!;
      assert.equal(frame.kind, 'pipeline-join');
      if (mutation === 'option') Object.assign(state, { pipefail: null });
      else if (mutation === 'selected') Object.assign(frame, { pipefail: null });
      else if (mutation === 'status') Object.assign(frame, { status: 257 });
      else Object.assign(Object.values(state.tasks)[0]!, { pipefail: 'yes' });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 100 } });
    await assert.rejects(restored.run(), /Command limit/);
    assert.equal(failures, 1);
  } finally { await fs.destroy(); }
});

test("a live stage pause retains binary buffers, completed failures and cumulative quotas", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { calls.push('produce'); await context.stdout.write(Uint8Array.from([0, 255, 10])); return { exitCode: 3 }; } },
    { name: 'middle', execute: async context => { calls.push('middle'); for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 5 }; } },
    { name: 'copy', execute: async context => { calls.push('copy'); for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'set -o pipefail; produce | middle | copy';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal,
    limits: { maxCommands: 5, maxPipelineBytes: 6, maxOutputBytes: 9, maxInputBytes: 6 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'pipeline-stage-enter' && event.index === 1) { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.deepEqual(calls, []);
    const snapshot = execution.snapshot();
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 100, maxPipelineBytes: 100, maxOutputBytes: 100, maxInputBytes: 100 } });
    for (let count = 0; count < 60; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished');
    assert.equal(restored.result.exitCode, 5);
    assert.deepEqual(calls, ['produce', 'middle', 'copy']);
    assert.deepEqual([...restored.result.stdout], [0, 255, 10]);
    const state = JSON.parse(restored.snapshot()) as Snapshot;
    assert.equal(state.inputBytes, 6);
    assert.equal(state.outputBytes, 9);
    assert.equal(state.limits.maxPipelineBytes, 6);
    assert.deepEqual(Object.keys(state.descriptions).sort(), ['stderr', 'stdin', 'stdout']);
  } finally { controller.abort(); await fs.destroy(); }
});
