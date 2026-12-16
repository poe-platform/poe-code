import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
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
    const prepared = await readFile(new URL('../dist/runtime/ruby.wasm', import.meta.url));
    assert.equal(compile.mock.callCount(), 1);
    const compiled = compile.mock.calls[0]!.arguments[0] as Uint8Array;
    assert.ok(Buffer.from(limitRubyMemory(prepared, memoryBytes)).equals(compiled),
      'runtime compilation must only set the memory limit, preserving the packaged loop checks');
  } finally { await fs.destroy(); }
});
