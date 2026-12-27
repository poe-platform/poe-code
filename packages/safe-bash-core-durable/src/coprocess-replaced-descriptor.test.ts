import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, resolveFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results: replacement descriptors survive, originals close.
for (const slot of [63, 60]) for (const fixture of [
  { redirect: `${slot}<<<replacement`, output: 'replacement\n' },
  { redirect: `3<<<replacement ${slot}<&3`, output: 'replacement\n' },
  { redirect: `${slot}<&0`, output: 'input' },
  { redirect: `${slot}</replacement`, output: 'replacement' },
  { redirect: `${slot}< <(printf replacement)`, output: 'replacement' },
  { redirect: `${slot}<&- ${slot}<<<replacement`, output: 'replacement\n' },
  { redirect: `${slot}<<<replacement ${slot}<&${slot}`, output: 'replacement\n' },
  { redirect: `${slot}<&${slot}`, output: null },
  { redirect: `62<&63 ${slot}<&62`, output: null },
  { prefix: `exec ${slot}<<<replacement; `, redirect: '', output: null },
]) for (const monitor of [false, true]) for (const restore of [false, true])
  test(`replaced coprocess slot: ${fixture.prefix ?? ''}${fixture.redirect}, fd=${slot}, monitor=${monitor}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    await writeFuseFile(fs, '/replacement', new TextEncoder().encode('replacement'));
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++;
      if (fixture.output === null) {
        await assert.rejects(resolveFusePath(context.fs, context.args[0]!), { code: 'ENOENT' });
        return { exitCode: 1 };
      }
      await context.stdout.write(await readFuseFile(context.fs, context.args[0]!, { maxBytes: 1024 }));
      return { exitCode: 0 };
    } }]);
    const source = `${monitor ? 'set -m; ' : ''}coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID; exec 8>&\${WORK[1]};
      ${fixture.prefix ?? ''}cat /dev/fd/${slot} ${fixture.redirect}; printf 'status:%s\n' "$?"; printf 'done\n' >&8; exec 8>&-; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, stdin: 'input' });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
      assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), `${fixture.output ?? ''}status:${fixture.output === null ? 1 : 0}\n`);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });
