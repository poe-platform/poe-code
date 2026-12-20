import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, stdin = '') {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('upstream jq evaluates generators and regular expressions over stdin', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(createJqCommand(), ['-c', '[.[] | capture("(?<name>[a-z]+)-(?<id>[0-9]+)") | .id |= tonumber]'], fs, '["item-12","row-34"]');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ name: 'item', id: 12 }, { name: 'row', id: 34 }]);
  } finally { await fs.destroy(); }
});

test('jq reads filters and imported modules through SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/helpers.jq', new TextEncoder().encode('def twice: . * 2;'));
    await writeFuseFile(fs, '/filter.jq', new TextEncoder().encode('include "helpers"; .value | twice'));
    await writeFuseFile(fs, '/input.json', new TextEncoder().encode('{"value":21}'));
    const result = await run(createJqCommand(), ['-L', '/', '-f', '/filter.jq', '/input.json'], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '42\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.json')), '{"value":21}');
  } finally { await fs.destroy(); }
});

test('jq preserves syntax and false-result exit statuses', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal((await run(createJqCommand(), ['-n', '['], fs)).exitCode, 3);
    assert.equal((await run(createJqCommand(), ['-ne', 'false'], fs)).exitCode, 1);
  } finally { await fs.destroy(); }
});

test('jq runs user test suites without attempting to create native threads', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(createJqCommand(), ['--run-tests'], fs, '.[]\n[1,2]\n1\n2\n\n');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(result.stdout.startsWith("Test #1: '.[]' at line number 1\n1 of 1 tests passed (0 malformed, 0 skipped)\n"));
    assert.ok(result.stdout.includes('Test jq exhaust and reuse\n'));
  } finally { await fs.destroy(); }
});

test('cancellation stops an unbounded jq generator and releases its reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const abort = new AbortController(), reason = new Error('stop jq');
  let reserved = 0;
  try {
    const result = createJqCommand().execute({ command: 'jq', args: ['-nc', 'repeat(1)'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), signal: abort.signal,
      stdout: { async write() { abort.abort(reason); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    await assert.rejects(Promise.resolve(result), error => error === reason);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});

test('cancellation stops CPU-only jq execution and permits recovery', { timeout: 2000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const abort = new AbortController(), reason = new Error('stop computing');
  let reserved = 0, stdout = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = createJqCommand().execute({ command: 'jq',
      args: ['-n', '--unbuffered', '"ready", (reduce range(0;1000000000) as $i (0; . + 1))'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: abort.signal,
      stdout: { async write(bytes) {
        stdout += Buffer.from(bytes).toString();
        if (stdout === '"ready"\n') timer ??= setTimeout(() => abort.abort(reason), 25);
      } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    await assert.rejects(Promise.resolve(result), error => error === reason);
    assert.equal(stdout, '"ready"\n');
    assert.equal(reserved, 0);
    const recovery = await run(createJqCommand(), ['-n', '6*7'], fs);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '42\n');
  } finally { clearTimeout(timer); await fs.destroy(); }
});

test('output limits terminate jq instead of retaining an unbounded result', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(createJqCommand({ limits: { maxOutputBytes: 1024 } }), ['-nc', 'repeat(1)'], fs);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes('output limit exceeded'), result.stderr);
  } finally { await fs.destroy(); }
});

for (const count of [100, 1000]) test(`jq pretty-prints ${count} Unicode records with bounded stdout writes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const records = Array.from({ length: count }, (_, i) => ({ i, label: `żółć Ελληνικά ${i}`, ok: i % 2 === 0 }));
  const source = new TextEncoder().encode(JSON.stringify(records));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'jq', args: ['.', '/input.json'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  try {
    await writeFuseFile(fs, '/input.json', source);
    const result = await createJqCommand().execute({ ...context, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    const complete = Buffer.concat(stdout);
    assert.equal(complete.toString(), JSON.stringify(records, null, 2) + '\n');
    assert.ok(stdout.length <= 16, `jq used ${stdout.length} writes for ${complete.length} bytes`);
    stdout.length = 0;
    const limited = await createJqCommand({ limits: { maxOutputBytes: 1024 } }).execute({ ...context, signal: AbortSignal.timeout(5000) });
    assert.equal(limited.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /output limit exceeded/);
    const reason = new FsError('EPIPE');
    await assert.rejects(Promise.resolve(createJqCommand().execute({ ...context, signal: AbortSignal.timeout(5000),
      stdout: { async write() { throw reason; } } })), error => error === reason);
    stdout.length = 0;
    stderr.length = 0;
    const recovery = await createJqCommand().execute({ ...context, signal: AbortSignal.timeout(5000) });
    assert.equal(recovery.exitCode, 0);
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(Buffer.concat(stdout), complete);
    assert.deepEqual(await readFuseFile(fs, '/input.json'), source);
  } finally { await fs.destroy(); }
});

test('jq flushes pending values on a parse error and preserves raw output and early exits', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const failed = await run(createJqCommand(), ['.'], fs, '"kept"\n{');
    assert.equal(failed.exitCode, 5);
    assert.equal(failed.stdout, '"kept"\n');
    assert.match(failed.stderr, /parse error/);
    const raw = await run(createJqCommand(), ['-j', '.[]'], fs, '["żółć\\u0000", "Ελληνικά"]');
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.equal(raw.stdout, 'żółć\0Ελληνικά');
    const version = await run(createJqCommand(), ['--version'], fs);
    assert.equal(version.exitCode, 0);
    assert.equal(version.stdout, 'jq-1.8.2\n');
  } finally { await fs.destroy(); }
});

test('jq --unbuffered delivers a value before waiting for the next input', async () => {
  const fs = createMemoryFuseFileSystem();
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createJqCommand().execute({ command: 'jq', args: ['--unbuffered', '-r', '.'], fs, cwd: '/', env: {},
      stdin: (async function* () {
        yield new TextEncoder().encode('"first"\n');
        await first;
        yield new TextEncoder().encode('"second"\n');
      })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); if (Buffer.concat(stdout).toString() === 'first\n') release(); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.equal(Buffer.concat(stdout).toString(), 'first\nsecond\n');
  } finally { release(); await fs.destroy(); }
});

for (const [operand, diagnostic] of [
  ['/dir', 'jq: error: Is a directory\n'],
  ['/missing.json', 'jq: error: Could not open file /missing.json: No such file or directory\n'],
] as const) {
  test(`jq reports ${operand} and continues to the next input`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/dir');
      await writeFuseFile(fs, '/good.json', new TextEncoder().encode('{"a":1}\n'));
      const result = await run(createJqCommand(), ['-c', '.', operand, '/good.json'], fs);
      assert.equal(result.stdout, '{"a":1}\n');
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, diagnostic);
    } finally { await fs.destroy(); }
  });
}
