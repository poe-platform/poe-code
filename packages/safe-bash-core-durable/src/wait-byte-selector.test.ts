import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const prefix of ['%', '%?', '']) test('missing raw-byte wait operand retains its diagnostic category: ' + prefix, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const operand = [...bytes(prefix), 255], source = Uint8Array.from([...bytes("wait '"), ...operand, 39]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, prefix ? 127 : 1);
    assert.deepEqual([...execution.result.stderr], prefix ? [...bytes('wait: '), ...operand, ...bytes(': no such job\n')]
      : [...bytes('wait: `'), ...operand, ...bytes("': not a pid or valid job spec\n")]);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

test('missing raw-byte selector diagnostics survive partial pipe output without reissuing the reader', async () => {
  const fs = createMemoryFuseFileSystem(); let readers = 0, writes = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    readers++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([...bytes("set -o pipefail; wait '%"), 255, ...bytes("' |& copy")]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'after-shell-write') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 127);
    assert.deepEqual([...execution.result.stdout], [...bytes('wait: %'), 255, ...bytes(': no such job\n')]);
    assert.equal(execution.result.stderr.length, 0); assert.equal(readers, 1); assert.ok(writes > 1);
  } finally { await fs.destroy(); }
});
