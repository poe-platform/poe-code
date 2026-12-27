import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const associative of [false, true]) for (const indirect of [false, true]) test(`conditional subscript invokes its host command once across restore: ${associative}, ${indirect}`, async () => {
  const source = `${associative ? 'declare -A a=([slot]=value)' : 'a=([2]=value)'}; declare -n ref=a; [[ -v '${indirect ? 'ref' : 'a'}[$(key)]' ]]; printf '%s' "$?"`;
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode(associative ? 'slot' : '2')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '0'); assert.equal(execution.result.stderr.length, 0); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('conditional reference retains its selected root when a signal redirects the name reference', async () => {
  const source = `declare -A a=([slot]=yes) b=([missing]=no); declare -n ref=a; trap 'declare -n ref=b' USR1; [[ -v 'ref[slot]' ]]; printf '%s:%s' "$?" "$ref"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), signals = 0;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'ref') { execution.deliverSignal('USR1'); signals++; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '0:'); assert.equal(execution.result.stderr.length, 0); assert.equal(signals, 1);
  } finally { await fs.destroy(); }
});

test('conditional reference rejects forged operand ownership and incomplete selections before invoking a command', async () => {
  const source = `declare -A a=([slot]=yes); [[ -v 'a[$(key)]' ]]`;
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-arithmetic-reference') break;
    for (const mutation of ['operand', 'phase', 'root', 'ready', 'reference']) {
      const snapshot = JSON.parse(execution.snapshot());
      const frame = snapshot.frames.findLast((entry: { kind: string }) => entry.kind === 'conditional');
      assert.ok(frame?.binding);
      if (mutation === 'operand') frame.operands[0] = 'a[different]';
      else if (mutation === 'phase') frame.phase = 'numeric';
      else if (mutation === 'root') delete frame.variable;
      else if (mutation === 'ready') frame.binding.ready = true;
      else delete frame.binding;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /snapshot/i, mutation);
    }
    assert.equal(calls, 0); await execution.run(); assert.equal(calls, 1); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
