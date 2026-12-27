import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

test('jq reads Unicode records with bounded file requests and charges the complete input', async () => {
  const memory = createMemoryFuseFileSystem();
  const records = Array.from({ length: 4096 }, (_, n) => ({ n, ok: n % 2 === 0, s: `żółć Ελληνικά ${n}` }));
  const source = new TextEncoder().encode(records.map(record => JSON.stringify(record)).join('\n') + '\n');
  let reads = 0, charged = 0, reserved = 0;
  const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
    reads++;
    return memory.read(...args);
  } };
  const stdout: Uint8Array[] = [];
  let stderr = '';
  const context = { command: 'jq', args: ['-c', '.', '/input.json'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr += Buffer.from(bytes).toString(); } },
    inputBudget: { maxBytes: source.length, check(bytes: number) { charged = bytes; } },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } },
  };
  try {
    await writeFuseFile(memory, '/input.json', source);
    const result = await createJqCommand({ limits: { maxInputBytes: source.length } }).execute({ ...context, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(source));
    assert.equal(charged, source.length);
    assert.equal(reserved, 0);
    assert.ok(reads <= 16, `jq used ${reads} reads for ${source.length} bytes`);

    stdout.length = 0; stderr = '';
    const limited = await createJqCommand({ limits: { maxInputBytes: source.length - 1 } }).execute({ ...context, signal: AbortSignal.timeout(5000) });
    assert.equal(limited.exitCode, 1);
    assert.match(stderr, /input limit exceeded/);
    assert.equal(stdout.length, 0);
    assert.equal(reserved, 0);
  } finally { await memory.destroy(); }
});

test('jq preserves short file reads and reports a later input error', async () => {
  const memory = createMemoryFuseFileSystem();
  let reads = 0, stdout = '', stderr = '';
  const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
    if (++reads === 3) throw new FsError('EIO');
    args[3] = Math.min(args[3], 4);
    return memory.read(...args);
  } };
  try {
    await writeFuseFile(memory, '/input.json', new TextEncoder().encode('1\n2\n3\n4\n5\n'));
    const result = await createJqCommand().execute({ command: 'jq', args: ['.', '/input.json'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(stdout, '1\n2\n3\n4\n');
    assert.equal(stderr, 'jq: error: I/O error\n');
  } finally { await memory.destroy(); }
});

for (const failure of ['cancel', 'budget'] as const) test(`jq releases file input resources after ${failure}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const abort = new AbortController(), reason = new Error(failure);
  let reserved = 0, reads = 0, stdout = '', stderr = '';
  const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
    const bytes = await memory.read(...args);
    reads++;
    if (failure === 'cancel') abort.abort(reason);
    return bytes;
  } };
  try {
    await writeFuseFile(memory, '/input.json', new TextEncoder().encode('1\n'.repeat(100000)));
    await assert.rejects(Promise.resolve(createJqCommand().execute({ command: 'jq', args: ['.', '/input.json'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), signal: abort.signal,
      inputBudget: { maxBytes: 200000, check() { if (failure === 'budget') throw reason; } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    })), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(reserved, 0);
    assert.equal(stdout, '');
    assert.equal(stderr, '');
  } finally { await memory.destroy(); }
});

for (const mode of ['-R', '-Rs']) test(`jq ${mode} preserves Unicode and NUL across file buffer boundaries`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = 'żółć'.repeat(20000) + '\0end\nlast\n';
  const stdout: Uint8Array[] = [];
  let stderr = '';
  try {
    await writeFuseFile(fs, '/input.txt', new TextEncoder().encode(source));
    const result = await createJqCommand().execute({ command: 'jq', args: [mode, '.', '/input.txt'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    const values = Buffer.concat(stdout).toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(values, mode === '-Rs' ? [source] : source.trimEnd().split('\n'));
  } finally { await fs.destroy(); }
});
