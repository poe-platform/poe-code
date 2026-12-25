import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const target of ['a[$(effect)]= #ignored[1]', 'a[$(effect)]=; #ignored[1]', '! a[$(effect)]', ' a[$(effect)]']) {
  for (const action of ['read', 'wait']) test(`${action} rejects the entire malformed reference before running its subscript: ${target}`, async () => {
    const fs = createMemoryFuseFileSystem(); let effects = 0;
    const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
    const source = action === 'read' ? `read '${target}' <<< data` : `: & child=$!; wait -p '${target}' "$child"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(effects, 0);
      assert.equal(execution.result.exitCode, 1); assert.equal(JSON.parse(execution.snapshot()).variables.a, undefined);
      assert.ok(new TextDecoder().decode(execution.result.stderr).includes('not a valid identifier'));
    } finally { await fs.destroy(); }
  });
}

for (const action of ['read', 'wait']) test(`${action} snapshots reject a source whose reference ends before its claimed target`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = action === 'read' ? "read 'a[i++]' <<< data" : ": & child=$!; wait -p 'a[i++]' \"$child\"";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 150; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot());
      if (state.frames.at(-1)?.kind === action + '-target') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const target of ['a[i++]= #ignored[1]', '! a[i++]', ' a[i++]']) {
      const forged = JSON.parse(snapshot), frame = forged.frames.at(-1), parent = forged.frames.at(-2);
      forged.sources.find((entry: { script: number }) => entry.script === frame.reference).source = target + '=';
      if (action === 'read') parent.names[parent.index] = target;
      else parent.variable = target;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands }); await restored.run();
    assert.equal(restored.result.exitCode, 0); assert.equal(JSON.parse(restored.snapshot()).variables.i, '1');
  } finally { await fs.destroy(); }
});
