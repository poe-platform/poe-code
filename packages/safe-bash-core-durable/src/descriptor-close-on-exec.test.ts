import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, resolveFusePath } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 close-on-exec behavior; native tools do not run in tests.
for (const fixture of [
  { prefix: '', command: 'cat /dev/fd/3 3<&63', output: null },
  { prefix: 'exec 3<&63; ', command: 'cat /dev/fd/3', output: null },
  { prefix: 'exec 3<&63; ', command: 'cat /dev/fd/4 4<&3', output: null },
  { prefix: 'exec 3<&63; ', command: 'cat /dev/fd/3 3<&0', output: 'input' },
  { prefix: '', command: 'cat /dev/fd/3 63<<<replacement 3<&63', output: 'replacement\n' },
  { prefix: 'exec 63<&0; ', command: 'cat /dev/fd/63 63<&0', output: 'input' },
  { prefix: 'exec 63<&0; ', command: 'cat /dev/fd/63 63<&63', output: null },
  { prefix: '', command: 'cat /dev/fd/3 3<&0', output: 'input' },
  { prefix: 'exec 3<&0; ', command: 'cat /dev/fd/3', output: 'input' },
  ...[3, 9, 10, 20].flatMap(fd => [
    { prefix: `exec ${fd}<&63; exec ${fd}<<<replacement; `, command: `cat /dev/fd/${fd}`, output: fd < 10 ? 'replacement\n' : null },
    { prefix: `exec ${fd}<&63; exec ${fd}<&0; `, command: `cat /dev/fd/${fd}`, output: fd < 10 ? 'input' : null },
    { prefix: `exec ${fd}<&63; exec ${fd}<&-; `, command: `cat /dev/fd/${fd}`, output: null },
  ]),
]) for (const monitor of [false, true]) for (const restore of [false, true])
  test(`descriptor close-on-exec: ${fixture.prefix}${fixture.command}, monitor=${monitor}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++;
      if (fixture.output === null) {
        await assert.rejects(resolveFusePath(context.fs, context.args[0]!), { code: 'ENOENT' });
        return { exitCode: 1 };
      }
      await context.stdout.write(await readFuseFile(context.fs, context.args[0]!, { maxBytes: 1024 }));
      return { exitCode: 0 };
    } }]);
    const source = `${monitor ? 'set -m; ' : ''}coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID;
      ${fixture.prefix}${fixture.command}; printf 'status:%s\n' "$?"; printf 'done\n' >&\${WORK[1]}; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, stdin: 'input' });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
      assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), `${fixture.output ?? ''}status:${fixture.output === null ? 1 : 0}\n`);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

for (const redirect of ['63<<<replacement', '63<&0']) for (const restore of [false, true])
  test(`exec retains the original high close-on-exec slot: ${redirect}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
    const source = `coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID; exec ${redirect}; read -r value <&63;
      printf '%s\n' "$value"; printf 'done\n' >&\${WORK[1]}; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, stdin: 'input\n' });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'payload\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

for (const body of ['{ cat /dev/fd/3; } 3<<<replacement', 'f(){ cat /dev/fd/3; }; f 3<<<replacement', 'cat /dev/fd/3 3<<<replacement'])
  test(`redirection undo restores close-on-exec after ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      if (++calls === 1) await context.stdout.write(await readFuseFile(context.fs, '/dev/fd/3', { maxBytes: 1024 }));
      else await assert.rejects(resolveFusePath(context.fs, '/dev/fd/3'), { code: 'ENOENT' });
      return { exitCode: 0 };
    } }]);
    const source = `coproc WORK { read -r done; }; worker=$WORK_PID; exec 3<&63; ${body}; cat /dev/fd/3;
      printf 'done\n' >&60; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'replacement\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

test('descriptor flag checkpoints reject invalid slots and undo flags', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'coproc WORK { read -r done; }; worker=$WORK_PID; : 3<&63; printf "done\\n" >&60; wait "$worker"';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let ready = false;
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      if (event.kind === 'after-redirection' && event.fd === 3) { ready = true; break; }
    }
    assert.equal(ready, true);
    const snapshot = execution.snapshot();
    for (const flags of [[0], [3, 3], [99], ['3'], null]) {
      const state = JSON.parse(snapshot); state.closeOnExec = flags;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const state = JSON.parse(snapshot), redirect = state.frames.find((frame: { kind: string }) => frame.kind === 'redirect');
    assert.ok(redirect?.undo.length); redirect.undo[0].execRestore = true;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0);
    assert.deepEqual(JSON.parse(restored.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`background external invocation closes flagged pipe writers before reading, restore=${restore}`, { timeout: 1000 }, async context => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(command) {
    calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; cat <&4 & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
  try {
    let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const wrap of ['subshell', 'background'] as const) test(`external filtering retains descriptors for later ${wrap} shell commands`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', async execute(context) {
    calls++; await assert.rejects(resolveFusePath(context.fs, '/dev/fd/3'), { code: 'ENOENT' }); return { exitCode: 0 };
  } }]);
  const body = 'inspect; read -r value <&3; printf "%s\\n" "$value"';
  const source = `coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID; exec 3<&63;
    ${wrap === 'subshell' ? `(${body})` : `{ ${body}; } & reader=$!; wait "$reader"`}; printf 'done\n' >&60; wait "$worker"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'payload\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
