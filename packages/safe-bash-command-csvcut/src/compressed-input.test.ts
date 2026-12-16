import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { CsvBudget } from 'safe-bash-csv-engine';
import { openCsvInput } from './compressed-input.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { csvcut, type CsvcutCommandOptions } from './command.js';

// Python gzip/bz2/lzma recordings of the same CSV; csvkit 2.2.0 opens by suffix.
const plain = new TextEncoder().encode('name,city\nAda,London\n');
const archives = {
  gz: '1f8b08008ad7216b02ffcb4bcc4dd549ce2ca9e4724c49d4f1c9cf4bc9cfe30200f7f298c515000000',
  bz2: '425a6839314159265359506a9cbf000007d5800010000420042e2384202000228c98d1a040000c2f3f696484342c781bcd177245385090506a9cbf',
  xz: 'fd377a585a000004e6d6b4460200210116000000742fe5a30100146e616d652c636974790a4164612c4c6f6e646f6e0a0000000059ee263ffbb98fcc00012d152f0b716d1fb6f37d010000000004595a',
};
async function run(path: string, bytes: Uint8Array, options: CsvcutCommandOptions = {}, sdk = false) {
  const fs = createMemoryFuseFileSystem();
  if (path !== '-') await writeFuseFile(fs, '/' + path, bytes);
  let stdout = '', stderr = '', stdinReads = 0;
  const context = {
    command: 'csvcut', args: ['-c', 'city', path], cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { stdinReads++; yield bytes; })(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as CommandContext;
  try {
    const result = await csvcut(context, sdk ? { include: 'city', filePath: path } : undefined, options);
    if (path !== '-') {
      assert.equal(stdinReads, 0);
      assert.deepEqual(await readFuseFile(fs, '/' + path), bytes);
    }
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}
for (const [suffix, hex] of Object.entries(archives)) {
  const bytes = new Uint8Array(Buffer.from(hex, 'hex'));
  test(`csvcut opens named .${suffix} CSV in CLI and SDK`, async () => {
    for (const sdk of [false, true]) assert.deepEqual(await run('data.csv.' + suffix, bytes, {}, sdk), {
      exitCode: 0, stdout: 'city\nLondon\n', stderr: '',
    });
  });
  test(`csvcut rejects corrupt .${suffix} without output or file changes`, async () => {
    const result = await run('data.csv.' + suffix, plain);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^csvcut: /);
  });
  test(`csvcut reads concatenated .${suffix} members and rejects truncation`, async () => {
    assert.deepEqual(await run('data.csv.' + suffix, new Uint8Array([...bytes, ...bytes])), {
      exitCode: 0, stdout: 'city\nLondon\ncity\nLondon\n', stderr: '',
    });
    const truncated = await run('data.csv.' + suffix, bytes.subarray(0, bytes.length - 8));
    assert.equal(truncated.exitCode, 1);
    assert.equal(truncated.stdout, suffix === 'bz2' ? '' : 'city\nLondon\n');
    assert.equal(truncated.stderr, 'csvcut: Invalid compressed CSV input\n');
  });
  test(`csvcut bounds compressed and expanded .${suffix} input`, async () => {
    for (const limits of [{ inputBytes: 10 }, { decodedBytes: 10 }, { work: 200 }]) {
      const result = await run('data.csv.' + suffix, bytes, { limits });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, suffix === 'gz' && 'work' in limits ? 'city\n' : '');
    }
  });
}
test('csvcut still reads plain named files and stdin', async () => {
  for (const path of ['data.csv', '-', 'data.csv.GZ']) assert.deepEqual(await run(path, plain), {
    exitCode: 0, stdout: 'city\nLondon\n', stderr: '',
  });
});

test('high-ratio gzip cannot bypass the expanded input limit', async () => {
  const bytes = new Uint8Array(gzipSync('name,city\n' + 'Ada,London\n'.repeat(10000)));
  assert.ok(bytes.length < 1024);
  const result = await run('data.csv.gz', bytes, { limits: { inputBytes: 1024 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'csvcut: inputBytes limit exceeded\n');
});

test('compressed input cancellation preserves the reason and retires its source', async () => {
  const controller = new AbortController();
  const budget = new CsvBudget({}, controller.signal);
  let started!: () => void, retired = 0;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const source = (async function* () {
    try {
      started();
      await new Promise<void>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
      yield plain;
    } finally { retired++; }
  })();
  const stream = openCsvInput(source, 'data.csv.gz', budget, controller.signal);
  const pending = stream[Symbol.asyncIterator]().next();
  const rejected = assert.rejects(pending, reason => reason === 0);
  await ready;
  controller.abort(0);
  await rejected;
  assert.equal(retired, 1);
  budget.dispose();
});
