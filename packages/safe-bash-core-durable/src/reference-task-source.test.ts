import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const body of ['<(record child; printf X)', '$(record child; printf X)', '`record child; printf X`']) {
  for (const bytes of [false, true]) for (const restore of [false, true]) test(`reference child retains source ownership: ${body}, bytes=${bytes}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), calls: string[] = [];
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
    const text = `record before; declare -A a; ref='a[\${missing:-${body}} ]'; printf %s "\${!ref}"; record after`;
    const source = bytes ? Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte)) : text;
    let execution = new DurableExecution(source, { fs, commands }), captured = false, wrote = false;
    try {
      for (let steps = 0; steps < 600 && execution.executionState !== 'finished'; steps++) {
        await execution.step();
        const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
        for (const task of [state, ...Object.values(state.tasks)] as { boundary: { source: string | number[] } | null; writes: { source: string | number[] }[] }[]) {
          if (task.boundary && JSON.stringify(task.boundary.source) !== JSON.stringify(state.source)) {
            captured = true;
            const original = task.boundary.source;
            task.boundary.source = 'unowned source';
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations }), /snapshot/i);
            task.boundary.source = original;
          }
          for (const write of task.writes) {
            wrote = true;
            const original = write.source; write.source = 'unowned source';
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations }), /snapshot/i);
            write.source = original;
          }
        }
        if (restore) execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(captured, body.startsWith('<')); assert.equal(wrote, body.startsWith('<'));
      assert.deepEqual(calls.toSorted(), ['after', 'before', 'child']);
      assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });
}
