import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { createFdCommand } from './index.js';

function ledger(limit = Infinity, deny = Infinity) {
  let live = 0, peak = 0, acquisitions = 0, releases = 0, attempts = 0;
  const reason = new Error('caller memory exhausted');
  return {
    reason,
    get live() { return live; }, get peak() { return peak; }, get attempts() { return attempts; },
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      if (++attempts === deny || live + bytes > limit) throw reason;
      live += bytes; peak = Math.max(peak, live); acquisitions++;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
    },
    assertReleased() { assert.equal(live, 0); assert.equal(releases, acquisitions); },
  };
}

async function fixture(args = ['-I', '-X', 'echo', '{}']) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  for (const name of ['a', 'b']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
  let stdout = '', stderr = '';
  const calls: string[][] = [];
  const context: CommandContext = {
    command: 'fd', args, cwd: '/work', env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, values) { calls.push([command, ...values]); return { exitCode: 0 }; },
  };
  return { context, calls, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

test('shared memory rejection precedes batch invocation and output', async () => {
  const f = await fixture(), memory = ledger(0);
  await assert.rejects(async () => createFdCommand().execute({ ...f.context, memoryBudget: memory }), error => error === memory.reason);
  assert.deepEqual(f.calls, []); assert.equal(f.stdout, ''); memory.assertReleased();
});

for (const args of [
  ['-I'], ['-I', '-l'], ['-I', '-X', 'echo', '{}'], ['-I', '-j2', '-x', 'echo', '{/}{.}'],
  ['-I', '--format', '{}'.repeat(4096)], ['-I', '-j1', '-x', 'echo', '{}'.repeat(4096)],
  ['--no-ignore-parent', '-H', '--format', '{/}', '--hyperlink=always'],
  ['-I', '-o', 'alice'], ['-I', '--batch-size', '1', '-X', 'echo'],
]) test(`live memory admits exact peak and releases every rejected acquisition: ${args.join(' ').slice(0, 60)}`, async () => {
  const f = await fixture(args);
  await mkdirFusePath(f.context.fs, '/work/aa');
  await writeFuseFile(f.context.fs, '/work/aa/child', new Uint8Array());
  await writeFuseFile(f.context.fs, '/work/.ignore', new TextEncoder().encode('missing\n'));
  await mkdirFusePath(f.context.fs, '/etc');
  await writeFuseFile(f.context.fs, '/etc/passwd', new TextEncoder().encode('alice:x:0:0::/:/bin/sh\n'));
  const measured = ledger();
  assert.equal((await createFdCommand().execute({ ...f.context, memoryBudget: measured })).exitCode, 0, f.stderr);
  assert.ok(measured.peak > 0); measured.assertReleased();
  const exact = ledger(measured.peak);
  assert.equal((await createFdCommand().execute({ ...f.context, memoryBudget: exact })).exitCode, 0, f.stderr);
  exact.assertReleased();
  for (let deny = 1; deny <= measured.attempts; deny++) {
    const rejected = ledger(Infinity, deny);
    await assert.rejects(async () => createFdCommand().execute({ ...f.context, memoryBudget: rejected }), error => error === rejected.reason);
    rejected.assertReleased();
  }
});

for (const failure of ['abort', 'filesystem', 'output', 'invocation'] as const)
test(`releases live search data after ${failure} failure`, async () => {
  const f = await fixture(failure === 'invocation' ? ['-I', '-j1', '-x', 'echo'] : ['-I']);
  const memory = ledger(), controller = new AbortController(), reason = new Error('stopped');
  const core = f.context.fs;
  let triggered = false;
  const context: CommandContext = { ...f.context, memoryBudget: memory, signal: controller.signal,
    fs: { ...core, async readdir(...args: Parameters<typeof core.readdir>) {
      const result = await core.readdir(...args);
      if (failure === 'filesystem') { triggered = true; throw new FsError('EIO'); }
      return result;
    } },
    stdout: { async write() {
      assert.ok(memory.live > 0); triggered = true;
      if (failure === 'abort') { controller.abort(reason); throw reason; }
      if (failure === 'output') throw new FsError('EPIPE');
    } },
    async invoke() { assert.ok(memory.live > 0); triggered = true; throw reason; },
  };
  if (failure === 'abort') await assert.rejects(async () => createFdCommand().execute(context), error => error === reason);
  else await createFdCommand().execute(context);
  assert.equal(triggered, true); assert.ok(memory.peak > 0); memory.assertReleased();
});

test('unvisited siblings remain charged while a nested directory is traversed', async () => {
  const liveInChild: number[] = [];
  for (const suffix of ['', 'x'.repeat(128)]) {
    const f = await fixture(['-I', '-t', 'f', '-X', 'echo']);
    await mkdirFusePath(f.context.fs, '/work/aa');
    await writeFuseFile(f.context.fs, '/work/aa/child', new Uint8Array());
    await writeFuseFile(f.context.fs, '/work/z' + suffix, new Uint8Array());
    const memory = ledger(), core = f.context.fs;
    let opened = 0;
    assert.equal((await createFdCommand({maxEntries: 5}).execute({ ...f.context, memoryBudget: memory,
      fs: { ...core, async opendir(...args: Parameters<typeof core.opendir>) {
        if (++opened === 2) liveInChild.push(memory.live);
        return core.opendir(...args);
      } },
    })).exitCode, 0, f.stderr);
    assert.equal(opened, 2); memory.assertReleased();
  }
  assert.ok(liveInChild[1]! >= liveInChild[0]! + 256, 'later sibling name must remain reserved during child traversal');
});

test('a repeated placeholder is admitted before formatting or invoking it', async () => {
  const f = await fixture(['-I', '-t', 'f', '-j1', '-x', 'echo', '{}'.repeat(4096)]);
  await mkdirFusePath(f.context.fs, '/work/aa');
  await writeFuseFile(f.context.fs, '/work/aa/' + 'z'.repeat(128), new Uint8Array());
  const memory = ledger(), reason = new Error('expansion refused');
  await assert.rejects(async () => createFdCommand().execute({ ...f.context,
    memoryBudget: { reserve(bytes) {
      if (bytes > 2_000_000) throw reason;
      return memory.reserve(bytes);
    } },
  }), error => error === reason);
  assert.deepEqual(f.calls.map(call => call[1]), ['./a'.repeat(4096)]);
  memory.assertReleased();
});
