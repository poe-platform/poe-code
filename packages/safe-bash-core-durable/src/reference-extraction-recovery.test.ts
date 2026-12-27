import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('extracted command substitutions retain original offsets and execute once across restore', async () => {
  const fs = createMemoryFuseFileSystem(), argumentsSeen: string[][] = [];
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    argumentsSeen.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 };
  } }]);
  const source = "declare -A a; ref='a[\"${missing:-$\"(effect \"two words\")\"}\"]'; read \"$ref\" <<< value";
  let execution = new DurableExecution(source, { fs, commands }), captured = false;
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'effect') {
        assert.equal(typeof event.source, 'string');
        assert.equal(event.offset, (event.source as string).indexOf('effect')); captured = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(captured, true);
    assert.deepEqual(argumentsSeen, [['two', 'words']]);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a.elements, [['two', 'value']]);
  } finally { await fs.destroy(); }
});

test('fatal reference expansions preserve their admitted failure through signals and reject forged source', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "declare -A a; trap 'handled=yes; missing=set' USR1; trap 'exited=yes' EXIT; read 'a[\"${missing:-${ke\"y\"}}\"]' <<< value; reached=yes";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-bad-substitution') {
        assert.equal(event.expression, '${ke"y"}'); assert.equal(event.source, source);
        const snapshot = execution.snapshot();
        for (const source of ['${key}', '', [255]]) {
          const forged = JSON.parse(snapshot);
          forged.frames.at(-1).source = source;
          assert.throws(() => DurableExecution.restore(forged.source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(signalled, true);
    const variables = JSON.parse(execution.snapshot()).variables;
    assert.equal(variables.handled, 'yes'); assert.equal(variables.exited, 'yes'); assert.equal(variables.reached, undefined);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '${ke"y"}: bad substitution\n');
  } finally { await fs.destroy(); }
});

test('extracted parameter operands preserve invalid UTF-8 bytes across restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const text = "declare -A a; key='X'; read 'a[\"${missing:-$\"key\"}\"]' <<< value";
  const source = Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte));
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a.elements, [[[255], 'value']]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a malformed parameter never executes substitutions inside its invalid name', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = "declare -A a; read 'a[${bad name$(effect)}]' <<< value; reached=yes";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(effects, 0); assert.equal(JSON.parse(execution.snapshot()).variables.reached, undefined);
  } finally { await fs.destroy(); }
});
