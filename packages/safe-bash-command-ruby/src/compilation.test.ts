import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';
import { limitRubyMemory } from './wasm.js';

async function execute(command: ReturnType<typeof createRubyCommand>, source: string, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments(['-e', source]);
    const result = await command.execute({
      command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(),
      file: result.exitCode === 0 ? new TextDecoder().decode(await readFuseFile(fs, '/owned')) : undefined };
  } finally { await fs.destroy(); }
}

test('equivalent fresh and reused definitions share compilation while keeping invocation state separate', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  let loads = 0;
  const commands = ['first', 'second'].map((value, index) => createRubyCommand({
    libraries: [{ selected: async () => {
      loads++;
      return new Map([['selected.rb', new TextEncoder().encode(`VALUE = '${value}'`)]]);
    } }],
    limits: index === 0 ? {} : { memoryBytes: 256 * 1024 * 1024, outputBytes: 4096 },
  }));
  assert.equal(compile.mock.callCount(), 0, 'registration remains lazy');
  const source = `
require '/.ruby-libraries/selected.rb'
puts defined?($private_state) || 'fresh'; $private_state = 42
puts File.exist?('/owned'); File.write('/owned', VALUE); puts VALUE
`;
  for (let iteration = 0; iteration < 2; iteration++) {
    const results = await Promise.all(commands.map(command => execute(command, source)));
    assert.deepEqual(results, ['first', 'second'].map(value => ({
      exitCode: 0, stdout: `fresh\nfalse\n${value}\n`, stderr: '', file: value,
    })));
    assert.equal(compile.mock.callCount(), 1, 'concurrent registrations and repeated invocations reuse one module');
  }
  assert.equal(loads, 4, 'library loading belongs to each invocation');
});

test('distinct memory maxima compile distinct prepared artifacts', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  const prepared = brotliDecompressSync(await readFile(new URL('../dist/runtime/ruby.wasm.br', import.meta.url)));
  for (const memoryBytes of [128, 192].map(mib => mib * 1024 * 1024)) {
    const result = await execute(createRubyCommand({ limits: { memoryBytes } }), "File.write('/owned', 'ok')");
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '', file: 'ok' });
    assert.deepEqual(compile.mock.calls.at(-1)!.arguments[0], limitRubyMemory(prepared, memoryBytes));
  }
  assert.equal(compile.mock.callCount(), 2);
  assert.notStrictEqual(await compile.mock.calls[0]!.result, await compile.mock.calls[1]!.result);
});

test('a failed compilation can be retried by another equivalent definition', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  compile.mock.mockImplementationOnce(async () => { throw new Error('compile failed'); });
  const options = { limits: { memoryBytes: 320 * 1024 * 1024 } };
  const failed = await execute(createRubyCommand(options), "File.write('/owned', 'ok')");
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /compile failed/);
  assert.deepEqual(await execute(createRubyCommand(options), "File.write('/owned', 'ok')"), {
    exitCode: 0, stdout: '', stderr: '', file: 'ok',
  });
  assert.equal(compile.mock.callCount(), 2);
});

test('cancelling one caller leaves shared compilation available to another', async t => {
  const original = WebAssembly.compile;
  let started!: () => void, resume!: () => void;
  const compiling = new Promise<void>(resolve => { started = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  const compile = t.mock.method(WebAssembly, 'compile', async (bytes: BufferSource) => {
    started();
    await released;
    return original(bytes);
  });
  const options = { limits: { memoryBytes: 384 * 1024 * 1024 } };
  const controller = new AbortController(), reason = new Error('cancel compilation wait');
  const source = "File.write('/owned', 'ok')";
  const cancelled = execute(createRubyCommand(options), source, controller.signal);
  await compiling;
  const surviving = execute(createRubyCommand(options), source);
  try {
    const rejected = assert.rejects(cancelled, error => error === reason);
    controller.abort(reason);
    await rejected;
  } finally { resume(); }
  assert.deepEqual(await surviving, { exitCode: 0, stdout: '', stderr: '', file: 'ok' });
  assert.equal(compile.mock.callCount(), 1);
});
