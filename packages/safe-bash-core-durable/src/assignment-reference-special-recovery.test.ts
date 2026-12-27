import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const body of ['read -r ref <<< value', 'getopts a ref -a', 'printf -v ref "%s" value']) {
  for (const restore of [false, true]) test(`failed assignment stays rejected after a signal: ${body}, restore=${restore}`, async () => {
    const source = `declare -n ref='arr[-1]'; trap 'arr=(signal)' USR1; ${body}; printf 'status:%s|' "$?"; declare -p arr`;
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
    let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
    try {
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (!interrupted && event.kind === 'before-arithmetic-error') {
          assert.equal(event.message, 'arr[-1]: bad array subscript');
          const saved = JSON.parse(execution.snapshot()); saved.frames.at(-1).unreadable = false;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
          interrupted = true; execution.deliverSignal('USR1');
        }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -a arr=([0]="signal")\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[-1]: bad array subscript\n');
      if (body.startsWith('getopts')) assert.equal(JSON.parse(execution.snapshot()).getopts.index, 2);
    } finally { await fs.destroy(); }
  });
}
