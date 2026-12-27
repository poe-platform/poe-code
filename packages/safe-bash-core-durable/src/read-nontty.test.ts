import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const fixture of [
  { source: 'IFS= read -ers -p prompt -i default value <<< "hello world"; record "$value" "$?"', rows: [['hello world', '0']], stderr: '' },
  { source: 'read -ei default value <<< ""; record "$value" "$?"', rows: [['', '0']], stderr: '' },
  { source: 'read -pPROMPT -iDEFAULT -rn3 value <<< "abcdef"; record "$value" "$?"', rows: [['abc', '0']], stderr: '' },
  { source: 'read -p prompt value 2>&- <<< "hello"; record "$value" "$?"', rows: [['hello', '0']], stderr: '' },
  { source: 'value=old; read -p; record "$value" "$?"', rows: [['old', '2']], stderr: 'read: -p: option requires an argument\n' },
  { source: 'value=old; read -i; record "$value" "$?"', rows: [['old', '2']], stderr: 'read: -i: option requires an argument\n' },
  { source: 'read -E value <<< "hello"; record "$value" "$?"', rows: [['', '2']], stderr: 'read: -E: invalid option\n' },
  { source: 'read -p "$(record prompt)" -i "$(record initial)" value <<< "actual"; record "$value"', rows: [['prompt'], ['initial'], ['actual']], stderr: '' },
]) test('read accepts nonterminal options across checkpoints: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, fixture.rows);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr); assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});
