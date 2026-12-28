import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { statFusePath, writeFuseFile, setattrFusePath, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';
import { limitRubyMemory } from './wasm.js';

test('command validation rejects invalid limits and conflicting selections', () => {
  assert.throws(() => createRubyCommand({ limits: { memoryBytes: 1 } }), /multiple/);
  assert.throws(() => createRubyCommand({ limits: { outputBytes: 0 } }), /limit/);
  const load = async () => new Map<string, Uint8Array>();
  assert.doesNotThrow(() => createRubyCommand({ libraries: [{ gem: load }, { gem: load }] }));
  assert.throws(() => createRubyCommand({ libraries: [{ gem: load }, { gem: async () => load() }] }), /Conflicting/);
});

test('built runtime executes offline without rewriting its prepared loop checks', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  const memoryBytes = 128 * 1024 * 1024;
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments(['-e', 'require "json"; File.binwrite("/bytes", [0,255].pack("C*")); puts JSON.generate([ARGV[0], File.binread("/bytes").bytes])', 'café 😀']);
    const result = await createRubyCommand({ limits: { memoryBytes } }).execute({ command: 'ruby', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), ['café 😀', [0, 255]]);
    const prepared = brotliDecompressSync(await readFile(new URL('../dist/runtime/ruby.wasm.br', import.meta.url)));
    assert.ok(!(await readdir(new URL('../dist/runtime/', import.meta.url))).includes('ruby.wasm'), 'package must not retain a duplicate raw executable');
    assert.equal(compile.mock.callCount(), 1);
    const compiled = compile.mock.calls[0]!.arguments[0] as Uint8Array;
    assert.ok(Buffer.from(limitRubyMemory(prepared, memoryBytes)).equals(compiled),
      'runtime compilation must only set the memory limit, preserving the packaged loop checks');
  } finally { await fs.destroy(); }
});

test('Ruby utime and lutime preserve virtual timestamps, links, contents and errors', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/file', new TextEncoder().encode('abc'));
    await setattrFusePath(fs, '/file', { mode: 0o600 });
    await symlinkFusePath(fs, '/file', '/link');
    const values = createCommandArguments(['-e', `
require 'json'
a = Time.at(1234567890, 123456789, :nanosecond)
m = Time.at(1234567891, 987654321, :nanosecond)
puts File.utime(a, m, '/link')
puts File.lutime(Time.at(12), Time.at(34), '/link')
s = File.stat('/file')
puts JSON.generate([s.atime.to_i, s.atime.nsec, s.mtime.to_i, s.mtime.nsec, s.size, File.read('/file')])
begin; File.utime(a, m, '/missing'); rescue Errno::ENOENT; puts 'missing'; end
begin; File.utime(a, m, '/usr/local/lib/ruby/4.0.0/json.rb'); rescue Errno::EROFS; puts 'readonly'; end
puts JSON.generate([s.mode & 0777, s.uid, s.gid])
`]);
    const result = await createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    const lines = Buffer.concat(stdout).toString().trim().split('\n');
    assert.deepEqual(lines.slice(0, 5), ['1', '1', '[1234567890,123456789,1234567891,987654321,3,"abc"]', 'missing', 'readonly']);
    // WASI preview1 has no POSIX mode/uid/gid fields; wasi-libc synthesizes them.
    assert.equal(lines[5], '[0,0,0]');
    const file = await statFusePath(fs, '/file');
    assert.equal(file.mtimeNs, 1234567891987654321n);
    assert.equal(file.mode, 0o100600);
    assert.equal(file.uid, 0);
    assert.equal(file.gid, 0);
    const link = await statFusePath(fs, '/link', { followFinal: false });
    assert.equal(link.atimeNs, 12000000000n);
    assert.equal(link.mtimeNs, 34000000000n);
  } finally { await fs.destroy(); }
});
