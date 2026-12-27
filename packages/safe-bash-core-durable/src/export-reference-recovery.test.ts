import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

test('export reference snapshots require an assigning operand', async () => {
  const source = 'declare -n x="target[2]"; export -A x=value';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-arithmetic-reference') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-2).kind, 'export');
    assert.deepEqual(state.variables.target, { kind: 'associative', elements: [] });
    const saved = JSON.parse(snapshot), frame = saved.frames.at(-2);
    frame.args[frame.index] = 'x';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run();
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.target, { kind: 'associative', elements: [['2', 'value']] });
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`export reference retains its selected target across a signal, restore=${restore}`, async () => {
  const source = 'i=0; target=(old); declare -n x="target[i++]"; trap "declare -n x=other; other=trap" USR1; export -a x+=new; printf "%s|" "$i"; declare -p x target other';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-reference' && event.name === 'target') {
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '1|declare -n x="other"\ndeclare -ax target=([0]="oldnew")\ndeclare -- other="trap"\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "export: `target[i++]': not a valid identifier\n");
  } finally { await fs.destroy(); }
});
