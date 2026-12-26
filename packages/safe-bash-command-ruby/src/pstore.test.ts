import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

async function execute(fs: ReturnType<typeof createMemoryFuseFileSystem>, source: string,
  options: { signal?: AbortSignal; output?: (text: string) => Promise<void> } = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const values = createCommandArguments(['-e', source]);
  const result = await createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values,
    fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); await options.output?.(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: options.signal ?? AbortSignal.timeout(10000) });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

function success(result: Awaited<ReturnType<typeof execute>>, stdout: string) {
  assert.deepEqual(result, { exitCode: 0, stdout, stderr: '' });
}

test('bundled PStore commits and reads a virtual file', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    success(await execute(fs, `
require 'pstore'
p = PStore.new('/records.pstore')
p.transaction { p['value'] = 42 }
p.transaction(true) { puts p['value'] }
`), '42\n');
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] += 1 }; p.transaction(true) { puts p['value'] }`), '43\n');
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] = 99; p.abort }; p.transaction(true) { puts p['value'] }`), '43\n');
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] = 99; raise 'abort' } rescue nil; p.transaction(true) { puts p['value'] }`), '43\n');
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction(true) { puts p['value'] }`), '43\n');
  } finally { await fs.destroy(); }
});

test('competing PStore transactions wait while independent stores and ordinary files progress', { timeout: 20000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  let entered!: () => void, release!: () => void, conflicted!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const conflict = new Promise<void>(resolve => { conflicted = resolve; });
  const setlk = fs.setlk!.bind(fs);
  fs.setlk = async (...args: Parameters<typeof setlk>) => {
    try { return await setlk(...args); }
    catch (error) { if ((error as { code?: string }).code === 'EAGAIN') conflicted(); throw error; }
  };
  const first = execute(fs, `STDOUT.sync = true; require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] = 1; STDOUT.write('locked') }`,
    { output: async () => { entered(); await gate; } });
  let second: ReturnType<typeof execute> | undefined;
  try {
    await ready;
    await symlinkFusePath(fs, '/records.pstore', '/alias.pstore');
    second = execute(fs, `require 'pstore'; p = PStore.new('/alias.pstore'); p.transaction { p['value'] += 1 }; p.transaction(true) { puts p['value'] }`);
    await conflict;
    success(await execute(fs, `require 'pstore'; p = PStore.new('/other.pstore'); p.transaction { p['value'] = 7 }; File.write('/ordinary', 'hello'); p.transaction(true) { puts p['value'] }`), '7\n');
    release();
    success(await first, 'locked');
    success(await second, '2\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/ordinary')), 'hello');
  } finally { release(); await Promise.allSettled([first, second]); await fs.destroy(); }
});

test('flock keeps independent descriptor owners, shared readers, nonblocking conflicts and explicit unlock', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    success(await execute(fs, `
File.write('/file', 'kept')
a = File.open('/file', 'r+')
b = File.open('/file', 'r+')
puts a.flock(File::LOCK_EX)
puts b.flock(File::LOCK_EX | File::LOCK_NB)
File.open('/file').close
puts b.flock(File::LOCK_SH | File::LOCK_NB)
puts a.flock(File::LOCK_UN)
puts b.flock(File::LOCK_SH)
puts a.flock(File::LOCK_SH)
puts a.flock(File::LOCK_EX | File::LOCK_NB)
b.close
puts a.flock(File::LOCK_EX | File::LOCK_NB)
puts File.read('/file')
begin; a.flock(0); rescue Errno::EINVAL; puts 'invalid'; end
a.close
`), '0\nfalse\nfalse\n0\n0\n0\nfalse\n0\nkept\ninvalid\n');
  } finally { await fs.destroy(); }
});

test('cancellation releases a held PStore lock and preserves the last commit', { timeout: 20000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('cancel PStore writer');
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  try {
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] = 42 }`), '');
    const running = execute(fs, `STDOUT.sync = true; require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] = 99; STDOUT.write('locked'); loop {} }`,
      { signal: controller.signal, output: async () => { entered(); } });
    const stopped = assert.rejects(running, error => error === reason);
    await ready;
    controller.abort(reason);
    await stopped;
    success(await execute(fs, `require 'pstore'; p = PStore.new('/records.pstore'); p.transaction { p['value'] += 1 }; p.transaction(true) { puts p['value'] }`), '43\n');
  } finally { controller.abort(reason); await fs.destroy(); }
});
