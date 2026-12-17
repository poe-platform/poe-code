import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource, type FuseFileSystem } from 'safe-bash-contracts';
import { createXanCommand, type XanLimits } from './index.js';
import { evalSyncXan } from './sync.js';
import { FsError } from 'safe-bash-contracts/errors';

async function run(args: string[], input: string, limits: Partial<XanLimits> = {}, wrap?: (fs: FuseFileSystem) => FuseFileSystem) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/input.csv', new TextEncoder().encode(input));
  await writeFuseFile(memory, '/output', new TextEncoder().encode('unchanged'));
  let active = 0, peak = 0, readBytes = 0, releases = 0;
  const fs: FuseFileSystem = { ...memory,
    async read(...params) {
      peak = Math.max(peak, ++active);
      try {
        const bytes = await memory.read(...params);
        readBytes += bytes.length;
        return bytes;
      } finally { active--; }
    },
    async release(...params) { releases++; await memory.release(...params); },
  };
  const values = createCommandArguments(args);
  let stdout = '', stderr = '';
  const result = await createXanCommand({ limits }).execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {},
    fs: wrap ? wrap(fs) : fs, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const output = new TextDecoder().decode(await readFuseFile(memory, '/output'));
  await memory.destroy();
  return { ...result, stdout, stderr, peak, readBytes, releases, output };
}

// xan count samples the first 128 rows and estimates using their median byte size.
// Reference: medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e, simd-csv 0.19.
test('approximate count samples instead of scanning the complete file', async () => {
  const input = 'v\n' + 'x\n'.repeat(128) + 'xxxxxxx\n'.repeat(4096);
  const result = await run(['count', '--approx', '/input.csv'], input, { maxRecords: 130 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '16512\n');
  assert.equal(result.stderr, '');
  assert.ok(result.readBytes < input.length);
  assert.equal(result.releases, 1);
  assert.equal((await run(['count', '/input.csv'], input)).stdout, '4224\n');
});

test('parallel count overlaps bounded file reads and preserves CSV records across ranges', async () => {
  const input = 'value,note\r\n' + '"a\nb","c""d"\r\n'.repeat(2000) + 'last,row';
  for (const flags of [['--parallel'], ['--threads', '2']]) {
    const result = await run(['count', ...flags, '/input.csv'], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '2001\n');
    assert.equal(result.stderr, '');
    assert.ok(result.peak > 1);
    if (flags[0] === '--threads') assert.equal(result.peak, 2);
    assert.equal(result.readBytes, input.length);
    assert.equal(result.releases, 1);
  }
});

test('small and single-thread counts retain the upstream fallback warning', async () => {
  for (const flags of [['--parallel'], ['--threads', '1']]) {
    const result = await run(['count', ...flags, '/input.csv'], 'v\nx\ny\n');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '2\n');
    assert.equal(result.stderr, 'nothing is actually parallelized!\n');
    assert.equal(result.peak, 1);
  }
});

test('approximate count keeps small-file and headerless results exact', async () => {
  for (const [input, count] of [['', 0], ['v\n', 0], ['v\nx\ny', 2]] as const) {
    const result = await run(['count', '-a', '/input.csv'], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${count}\n`);
  }
  const result = await run(['count', '-an', '/input.csv'], 'x\ny\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '2\n');
});

test('approximate count rejects nonseekable handles before reading or replacing output', async () => {
  const result = await run(['count', '-a', '/input.csv', '-o', '/output'], 'v\nx\n', {}, fs => ({
    ...fs, async fileInfo() { return { seekable: false }; },
  }));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /seekable/);
  assert.equal(result.readBytes, 0);
  assert.equal(result.output, 'unchanged');
  assert.equal(result.releases, 1);
});

test('sync count defers execution options to the asynchronous implementation', () => {
  for (const flags of [['-a'], ['--approx'], ['-t', '2'], ['--threads=2']]) {
    assert.equal(evalSyncXan(new Uint8Array(), ['count', ...flags, '/input.csv'], () => new TextEncoder().encode('v\nx\n')), undefined);
  }
});

test('parallel count enforces read, row, cell, memory and work limits before output', async () => {
  const input = 'v\n' + 'abcdef\n'.repeat(3000);
  for (const limits of [
    { maxInputBytes: 8192 }, { maxChunks: 1 }, { maxRecords: 2 },
    { maxCellBytes: 3 }, { maxRecordBytes: 3 }, { maxRetainedBytes: 1000 }, { maxWork: 100 },
  ]) {
    const result = await run(['count', '-t', '2', '/input.csv', '-o', '/output'], input, limits);
    assert.equal(result.exitCode, 1, JSON.stringify(limits));
    if (!limits.maxWork) assert.match(result.stderr, /limit exceeded/);
    else assert.equal(result.stderr, '');
    assert.equal(result.stdout, '');
    assert.equal(result.output, 'unchanged');
    assert.equal(result.releases, 1);
    if (limits.maxInputBytes) assert.ok(result.readBytes <= limits.maxInputBytes);
  }
});

test('parallel counting fills short reads without skipping or duplicating bytes', async () => {
  const input = 'v\n' + 'abc\n'.repeat(100);
  const result = await run(['count', '-t', '2', '/input.csv'], input, { maxChunkBytes: 32 }, fs => ({
    ...fs, read(ino, fh, offset, size, options) { return fs.read(ino, fh, offset, Math.min(size, 7), options); },
  }));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '100\n');
  assert.equal(result.stderr, '');
  assert.equal(result.readBytes, input.length);
  assert.equal(result.releases, 1);
});

test('count still validates alignment and rejects incompatible execution modes', async () => {
  const aligned = await run(['count', '-c', '/input.csv'], 'a,b\nx,y\n');
  assert.equal(aligned.exitCode, 0, aligned.stderr);
  assert.equal(aligned.stdout, '1\n');
  assert.equal(aligned.stderr, '');
  for (const flags of [['-c'], ['-a', '-c'], ['-p', '-a'], ['-t', '2', '-c']]) {
    const result = await run(['count', ...flags, '/input.csv'], 'a,b\nx\n');
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
  }
});

test('a failed parallel read cancels outstanding reads and releases its handle', async () => {
  let cancelled = 0;
  const result = await run(['count', '-p', '/input.csv', '-o', '/output'], 'v\n' + 'x\n'.repeat(20000), {}, fs => ({
    ...fs,
    async read(_ino, _fh, offset, _size, options) {
      if (offset === 0n) throw new FsError('EIO');
      return new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
      });
    },
  }));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EIO|I\/O/);
  assert.equal(result.stdout, '');
  assert.equal(result.output, 'unchanged');
  assert.equal(result.releases, 1);
  assert.equal(cancelled, 3);
});
