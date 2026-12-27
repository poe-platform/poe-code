import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const encoder = new TextEncoder();
for (const [argument, option] of [['-z', 'z'], ['-sz', 'z'], ['-spqz', 'z'], ['-x', 'x']] as const) {
  test('shopt identifies the first invalid flag and gives usage: ' + argument, async () => {
    for (const restore of [false, true]) {
      const fs = createMemoryFuseFileSystem();
      const commands = new CommandRegistry();
      const source = `shopt ${argument}`;
      let execution = new DurableExecution(source, { commands, fs });
      try {
        for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
          await execution.step();
          if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        }
        assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
        assert.equal(new TextDecoder().decode(execution.result.stderr), `shopt: -${option}: invalid option\nusage: shopt [-pqsu] [-o] [optname ...]\n`);
      } finally { await fs.destroy(); }
    }
  });
}
for (const invalid of [Uint8Array.of(255), encoder.encode('é'), encoder.encode('😀')]) {
  test('shopt flag diagnostics retain the first original byte: ' + invalid, async () => {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry();
    const source = Uint8Array.from([...encoder.encode("shopt '-s"), ...invalid, ...encoder.encode("'")]);
    let execution = new DurableExecution(source, { commands, fs });
    try {
      for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
      assert.deepEqual(execution.result.stderr, Uint8Array.from([...encoder.encode('shopt: -'), invalid[0]!, ...encoder.encode(': invalid option\nusage: shopt [-pqsu] [-o] [optname ...]\n')]));
    } finally { await fs.destroy(); }
  });
}

test('invalid shopt flags do not apply earlier flags or later option names', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'shopt -sz globstar nullglob; status=$?; shopt -q globstar; first=$?; shopt -q nullglob; record "$status" "$first" "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['2', '1', '1']]);
  } finally { await fs.destroy(); }
});

test('shopt diagnostics stream through bounded pipes without repeating bytes on restore', async () => {
  const fs = createMemoryFuseFileSystem();
  let invocations = 0, writes = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    invocations++;
    for await (const bytes of context.stdin) await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const source = Uint8Array.from([...encoder.encode("set -o pipefail; shopt '-s"), 255, ...encoder.encode("' |& copy")]);
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'after-shell-write') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2); assert.equal(invocations, 1); assert.ok(writes > 1);
    assert.deepEqual(execution.result.stdout, Uint8Array.from([...encoder.encode('shopt: -'), 255, ...encoder.encode(': invalid option\nusage: shopt [-pqsu] [-o] [optname ...]\n')]));
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
