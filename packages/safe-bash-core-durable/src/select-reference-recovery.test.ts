import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const key of ['-1', '@', '*']) for (const restore of [false, true]) test(`select rejects its saved element after a signal, key=${key}, restore=${restore}`, async () => {
  const source = `declare -n ref='arr[${key}]'; trap 'arr=(signal)' USR1; select ref in one two; do printf 'body|'; break; done <<< 1; printf 'status:%s|' "$?"; declare -p arr`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') {
        assert.equal(event.message, `arr[${key}]: bad array subscript`);
        const saved = JSON.parse(execution.snapshot()); saved.frames.at(-1).unreadable = false;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -a arr=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), `1) one\n2) two\n#? arr[${key}]: bad array subscript\n`);
  } finally { await fs.destroy(); }
});

test('select runs its host key once across every recovery boundary', async () => {
  const source = 'declare -A arr; declare -n ref=\'arr[$(key)]\'; select ref in one two; do break; done <<< 2; declare -p arr';
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A arr=([slot]="two" )\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '1) one\n2) two\n#? ');
  } finally { await fs.destroy(); }
});
