import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext, type CommandHandler } from 'safe-bash-contracts';
import { createProcessSignalChannel } from 'safe-bash-contracts/process';
import { createEnvCommand } from './index.js';

async function run(args: string[], execute: CommandHandler, overrides: Partial<CommandContext> = {}) {
  let stdout = '', stderr = '';
  const context: CommandContext = {
    command: 'env', args, cwd: '/', env: { OLD: 'old' }, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  };
  const result = await createEnvCommand({ execute }).execute(context);
  return { ...result, stdout, stderr, context };
}

test('env signal options execute the child with scoped environment, output, status and filesystem effects', async () => {
  const result = await run(['-i', '--ignore-signal=PIPE', '--block-signal=TERM', '--list-signal-handling', 'NEW=value', 'probe', 'literal'], async child => {
    assert.deepEqual(child.args, ['literal']);
    assert.deepEqual({ ...child.env }, { NEW: 'value' });
    await writeFuseFile(child.fs, '/effect', new TextEncoder().encode('done'));
    await child.stdout.write(new TextEncoder().encode('child\n'));
    return { exitCode: 23 };
  });
  assert.equal(result.exitCode, 23, result.stderr);
  assert.equal(result.stdout, 'child\n');
  assert.equal(result.stderr, 'PIPE       (13): IGNORE\nTERM       (15): BLOCK\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(result.context.fs, '/effect')), 'done');
  assert.deepEqual(result.context.env, { OLD: 'old' });
});

test('env forwards signal policy through literal invoke and retains owner cancellation', async () => {
  const source = createProcessSignalChannel();
  const controller = new AbortController();
  const seen: number[] = [];
  const result = await run(['--ignore-signal=PIPE', '--block-signal=TERM', 'probe'], async () => assert.fail('literal invoke must be used'), {
    signal: controller.signal, processSignals: source,
    async invoke(command, args, options) {
      assert.equal(command, 'probe');
      assert.deepEqual(args, []);
      const stop = options!.processSignals!.subscribe(async event => { seen.push(event.number); return { sequence: event.sequence }; });
      try {
        for (const [number, name] of [[13, 'PIPE'], [15, 'TERM'], [2, 'INT']] as const) await source.send({ number, name, target: 'process-group' });
      } finally { await stop(); }
      assert.equal(controller.signal.aborted, false);
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(seen, [2]);
});

test('env signal errors do not invoke the child and use GNU status 125', async () => {
  for (const args of [['--ignore-signal=BOGUS', 'probe'], ['--ignore-signal=KILL', 'probe'], ['-S', '--ignore-signal=0 probe']]) {
    const result = await run(args, async () => assert.fail('invalid options must not execute'));
    assert.equal(result.exitCode, 125, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /invalid signal|failed to set signal action/);
  }
});

test('printing the environment does not apply or report signal dispositions', async () => {
  const result = await run(['--ignore-signal=KILL', '--list-signal-handling'], async () => assert.fail('no command'));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'OLD=old\n');
  assert.equal(result.stderr, '');
});

test('ordinary env execution and cancellation retain their existing behavior', async () => {
  const result = await run(['-u', 'OLD', 'NEW=value', 'probe'], async child => {
    assert.deepEqual({ ...child.env }, { NEW: 'value' });
    return { exitCode: 7 };
  });
  assert.equal(result.exitCode, 7);
  assert.equal(result.stderr, '');
  const controller = new AbortController();
  const reason = new Error('owner cancellation');
  await assert.rejects(run(['--ignore-signal', '--block-signal', 'probe'], async child => {
    assert.equal(child.signal, controller.signal);
    controller.abort(reason);
    child.signal.throwIfAborted();
    return { exitCode: 0 };
  }, { signal: controller.signal }), error => error === reason);
});
