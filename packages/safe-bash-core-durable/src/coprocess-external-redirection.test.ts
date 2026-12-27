import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { resolveFusePath } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash permits direct foreground redirection from a coprocess descriptor.
// Subshell, background and pipeline readers do not inherit the original slot.
for (const mode of ['direct', 'monitored', 'pipeline', 'background', 'subshell'] as const)
  for (const restore of [false, true]) test(`external coprocess read redirection: ${mode}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let reads = 0;
    const commands = new CommandRegistry([createPrintfCommand(), {
      name: 'head', async execute(context) {
        reads++;
        await assert.rejects(resolveFusePath(context.fs, '/dev/fd/63'));
        await assert.rejects(resolveFusePath(context.fs, '/dev/fd/60'));
        for await (const chunk of context.stdin) { await context.stdout.write(chunk); break; }
        return { exitCode: 0 };
      },
    }, { name: 'cat', async execute(context) {
      for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const reader = 'head -n 1 <&${WORK[0]}';
    const body = mode === 'direct' ? reader : mode === 'monitored' ? 'set -m; ' + reader : mode === 'pipeline' ? reader + ' | cat' : mode === 'background' ? reader + ' & reader=$!; wait "$reader"' : '(' + reader + ')';
    const source = `coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID; ${body}; printf 'done\n' >&\${WORK[1]}; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      const allowed = mode === 'direct' || mode === 'monitored';
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), allowed ? 'payload\n' : ''); assert.equal(reads, allowed ? 1 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stderr).toLowerCase().includes('bad file descriptor'), !allowed);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

for (const modifier of ['', 'builtin command ']) for (const monitor of [false, true]) for (const restore of [false, true])
  test(`external coprocess write redirection retains only the selected output: modifier=${modifier}, monitor=${monitor}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let writes = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      writes++;
      await assert.rejects(resolveFusePath(context.fs, '/dev/fd/63'));
      await assert.rejects(resolveFusePath(context.fs, '/dev/fd/60'));
      for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = `${monitor ? 'set -m; ' : ''}coproc WORK { read -r request; printf 'reply:%s\n' "$request"; read -r done; }; worker=$WORK_PID;
      ${modifier}cat <<< hello >&\${WORK[1]} || printf 'fallback\n' >&\${WORK[1]};
      read -r reply <&\${WORK[0]}; printf '%s\n' "$reply"; printf 'done\n' >&\${WORK[1]}; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'reply:hello\n'); assert.equal(writes, 1);
      assert.equal(new TextDecoder().decode(execution.result.stderr).toLowerCase().includes('bad file descriptor'), false);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

for (const monitor of [false, true]) for (const restore of [false, true])
  test(`failed external redirection retains the caller's coprocess descriptor: monitor=${monitor}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'receive', execute() { assert.fail('failed redirection invoked its receiver'); } }]);
    const source = `${monitor ? 'set -m; ' : ''}coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID;
      receive <&\${WORK[0]} <&99; printf 'status:%s:' "$?"; read -r value <&\${WORK[0]}; printf '%s\n' "$value";
      printf 'done\n' >&\${WORK[1]}; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1:payload\n');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });
