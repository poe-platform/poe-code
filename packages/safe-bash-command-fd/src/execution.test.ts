import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext, CommandHandler } from 'safe-bash-contracts';
import { parseFdArguments } from './arguments.js';
import { createFdCommand, evalSyncFd, type FdCommandOptions } from './index.js';

// fd v10.2.0 doc/fd.1 and src/exec: commands are ordered per result/batch;
// -x stops that result's command chain on failure, -X continues later commands.
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  for (const name of ['a.txt', 'b b.txt', 'c.txt']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  return fs;
}
async function run(args: string[], execute: CommandHandler, options: FdCommandOptions = {}, signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const fs = await fixture();
  const result = await createFdCommand({ ...options, execute }).execute({
    command: 'fd', args: ['-I', ...args], cwd: '/work', fs, env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

test('repeated per-result commands preserve literal arguments, order, output and VFS effects', async () => {
  const calls: string[][] = [];
  const result = await run(['-j1', '-x', 'write', '{}', ';', '--exec', 'read', '{}'], async child => {
    calls.push([child.command!, ...child.args]);
    assert.equal(child.cwd, '/work');
    for await (const ignoredChunk of child.stdin) assert.fail('child input must be empty');
    const path = '/work/' + child.args[0]!.slice(2);
    if (child.command === 'write') await writeFuseFile(child.fs, path, new TextEncoder().encode(child.args[0]));
    else await child.stdout.write(await readFuseFile(child.fs, path));
    return { exitCode: 0 };
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, './a.txt./b b.txt./c.txt');
  assert.deepEqual(calls, ['a.txt', 'b b.txt', 'c.txt'].flatMap(name => [['write', './' + name], ['read', './' + name]]));
});

for (const size of [0, 1, 2, 3, 10]) test(`repeated batch commands obey batch size ${size}`, async () => {
  const calls: string[][] = [];
  const result = await run(['--batch-size=' + size, '-X', 'first', 'pre', '{/}', 'post', ';', '-X', 'second'], async child => {
    calls.push([child.command!, ...child.args]);
    return { exitCode: child.command === 'first' ? 7 : 0 };
  });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  const names = ['a.txt', 'b b.txt', 'c.txt'];
  const expected: string[][] = [];
  for (let i = 0; i < names.length; i += size || names.length) {
    const batch = names.slice(i, i + (size || names.length));
    expected.push(['first', 'pre', ...batch, 'post'], ['second', ...batch.map(name => './' + name)]);
  }
  assert.deepEqual(calls, expected);
});

for (const [args, concurrency] of [[['-j1'], 1], [['--threads=2'], 2], [[], Math.min(3, globalThis.navigator?.hardwareConcurrency ?? 2)]] as const)
test(`per-result execution has bounded concurrency: ${args.join(' ') || 'default'}`, async () => {
  let active = 0, peak = 0;
  const calls: string[] = [];
  const result = await run([...args, '-x', 'first', ';', '-x', 'second'], async child => {
    active++;
    peak = Math.max(peak, active);
    await setImmediate();
    calls.push(child.command + ':' + child.args[0]);
    active--;
    return { exitCode: child.command === 'first' && child.args[0] === './b b.txt' ? 3 : 0 };
  });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(active, 0);
  assert.equal(peak, concurrency);
  assert.equal(calls.length, 5);
  assert.ok(!calls.includes('second:./b b.txt'));
  for (const name of ['a.txt', 'c.txt']) assert.ok(calls.indexOf('first:./' + name) < calls.indexOf('second:./' + name));
});

test('execution options reject invalid counts and incompatible modes before side effects', async () => {
  for (const args of [
    ['-j0'], ['-j-1'], ['--threads=1.5'], ['--threads=9007199254740992'],
    ['--batch-size=-1', '-X', 'echo'], ['--batch-size=2'], ['--batch-size=0', '-x', 'echo'],
    ['-x', 'echo', ';', '-X', 'echo'], ['-X', 'echo', ';', '-x', 'echo'], ['-X', '{}'],
    ['-x', 'echo', ';', '-x'], ['-X', 'echo', ';', '-X', 'echo', '{}{}'],
  ]) {
    let called = false;
    const result = await run(args, async () => { called = true; return { exitCode: 0 }; });
    assert.equal(result.exitCode, 2, args.join(' '));
    assert.equal(called, false);
    assert.equal(result.stdout, '');
  }
  assert.equal(parseFdArguments(['-j3']).threads, 3);
  assert.equal(parseFdArguments(['--threads', '2']).threads, 2);
});

test('empty batches never invoke commands and ordinary threaded search still prints paths', async () => {
  for (const mode of ['-x', '-X']) {
    const result = await run(['missing', '--threads', '2', mode, 'echo', ';', mode, 'echo'], async () => { assert.fail('empty result must not invoke'); });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '', '']);
  }
  const result = await run(['-j2'], async () => { assert.fail('search must not invoke'); });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'a.txt\nb b.txt\nc.txt\n', '']);
  assert.equal(evalSyncFd(['-I', '-j2', '-x', 'echo', ';', '-x', 'echo'], '/work', () => undefined), undefined);
});

test('cancellation settles active invocations and skips remaining commands and results', async () => {
  const controller = new AbortController(), reason = new Error('stop fd');
  let active = 0;
  const calls: string[] = [];
  await assert.rejects(run(['-j2', '-x', 'first', ';', '-x', 'second'], async child => {
    active++;
    calls.push(child.command + ':' + child.args[0]);
    assert.equal(child.signal, controller.signal);
    await setImmediate();
    controller.abort(reason);
    active--;
    child.signal.throwIfAborted();
    return { exitCode: 0 };
  }, {}, controller.signal), error => error === reason);
  assert.equal(active, 0);
  assert.deepEqual(calls, ['first:./a.txt', 'first:./b b.txt']);
});

test('traversal limits still settle active invocations before returning failure', async () => {
  let active = 0;
  const calls: string[] = [];
  const result = await run(['-j4', '.', '/work', '/work', '-x', 'inspect'], async child => {
    active++;
    calls.push(child.args[0]!);
    await setImmediate();
    active--;
    return { exitCode: 0 };
  }, { maxEntries: 3 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /limit/u);
  assert.equal(active, 0);
  assert.equal(calls.length, 3);
});

test('context invocation retains the supplied cwd, signal and empty input', async () => {
  const fs = await fixture(), controller = new AbortController();
  const calls: string[][] = [];
  const context: CommandContext = {
    command: 'fd', args: ['-I', '-j1', '-x', 'one', ';', '-x', 'two'], cwd: '/work', fs, env: {}, signal: controller.signal,
    stdin: (async function* () { yield new TextEncoder().encode('parent input'); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
    async invoke(command, args, options) {
      assert.equal(options?.cwd, '/work');
      assert.equal(options?.signal, controller.signal);
      assert.equal(options?.stdinIsDefault, true);
      for await (const ignoredChunk of options!.stdin!) assert.fail('child input must be empty');
      calls.push([command, ...args]);
      return { exitCode: 0 };
    },
  };
  const result = await createFdCommand().execute(context);
  assert.equal(result.exitCode, 0);
  assert.equal(calls.length, 6);
});


test('a thrown invocation failure settles peers before reporting and stops new work', async () => {
  let active = 0;
  const calls: string[] = [];
  const result = await run(['-j2', '-x', 'inspect'], async child => {
    calls.push(child.args[0]!);
    active++;
    await setImmediate();
    active--;
    if (child.args[0] === './a.txt') throw new Error('invocation failed');
    return { exitCode: 0 };
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, '', 'fd: invocation failed\n']);
  assert.deepEqual(calls, ['./a.txt', './b b.txt']);
  assert.equal(active, 0);
});
