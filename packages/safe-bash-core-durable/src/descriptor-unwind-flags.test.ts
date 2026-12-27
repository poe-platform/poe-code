import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, resolveFusePath } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const flagged of [false, true]) for (const nested of [false, true]) for (const restore of [false, true])
  test(`fatal cleanup restores the original flag after repeated redirection: flagged=${flagged}, nested=${nested}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'cat', async execute(context) {
      calls++;
      if (flagged) await assert.rejects(resolveFusePath(context.fs, '/dev/fd/3'), { code: 'ENOENT' });
      else await context.stdout.write(await readFuseFile(context.fs, '/dev/fd/3', { maxBytes: 1024 }));
      return { exitCode: 0 };
    } }]);
    const redirects = flagged ? '3<<<temporary 3<&0' : '3<&63 3<<<temporary';
    const body = nested ? `f(){ g(){ false; }; g ${redirects}; }; f` : `f(){ false; }; f ${redirects}`;
    const source = `exec 3<<<original; coproc WORK { read -r done; }; worker=$WORK_PID; ${flagged ? 'exec 3<&63; ' : ''}
      trap 'printf "done\\n" >&60; wait "$worker"; cat /dev/fd/3' EXIT; set -e; ${body}`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(calls, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), flagged ? '' : 'original\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });
