import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { createTesseractCommand } from './index.js';

const scan = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
const original = new TextEncoder().encode('original');
const refusal = new Error('shared memory refused');
const maxOutputBytes = 256 * 1024;

class Budget {
  live = 0;
  peak = 0;
  requests: number[] = [];
  beforeReserve?: (bytes: number) => void;
  constructor(readonly limit = Infinity) {}
  reserve(bytes: number) {
    this.requests.push(bytes);
    this.beforeReserve?.(bytes);
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
    if (this.live + bytes > this.limit) throw refusal;
    this.live += bytes;
    this.peak = Math.max(this.peak, this.live);
    let released = false;
    return () => {
      assert.equal(released, false, 'reservation released twice');
      released = true;
      this.live -= bytes;
    };
  }
}

async function fixture(memoryBudget?: Budget) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', scan);
  await writeFuseFile(fs, '/out.txt', original);
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  let stdout = '', stderr = '';
  const context: CommandContext = {
    command: 'tesseract', args: ['input', 'out', 'txt'], cwd: '/', env: {}, fs,
    stdin: toByteSource(scan), signal: controller.signal,
    ...(memoryBudget ? { memoryBudget } : {}),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    registerCleanup(close) { cleanups.push(close); },
  };
  return {
    fs, context, controller, cleanups,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    async preserved() {
      assert.deepEqual(await readFuseFile(fs, '/out.txt'), original);
      assert.equal(stdout, '');
    },
    async close() {
      assert.equal(memoryBudget?.live ?? 0, 0);
      for (const cleanup of cleanups) await cleanup();
      await fs.destroy();
    },
  };
}

for (const input of ['input', 'stdin']) test(`${input}: owner refusal preserves the destination and reason`, async () => {
  const budget = new Budget(0), run = await fixture(budget);
  try {
    await assert.rejects(createTesseractCommand().execute({ ...run.context, args: [input, 'out', 'txt'] }), error => error === refusal);
    assert.ok(budget.requests.some(bytes => bytes > 0));
    assert.equal(run.stderr, '');
    await run.preserved();
  } finally { await run.close(); }
});

for (const input of ['input', 'stdin']) test(`${input}: accepting owner preserves OCR bytes and balances reservations`, async () => {
  const budget = new Budget(), run = await fixture(budget), baseline = await fixture();
  try {
    const command = createTesseractCommand({ limits: { maxOutputBytes } });
    assert.equal((await command.execute(baseline.context)).exitCode, 0, baseline.stderr);
    assert.equal((await command.execute({ ...run.context, args: [input, 'out', 'txt'] })).exitCode, 0, run.stderr);
    assert.deepEqual(await readFuseFile(run.fs, '/out.txt'), await readFuseFile(baseline.fs, '/out.txt'));
    assert.ok(budget.peak >= scan.length + 2 * maxOutputBytes, 'input and result coexist');
  } finally { await run.close(); await baseline.close(); }
});

test('refusing the result handoff leaves all destinations unchanged', async () => {
  const budget = new Budget(), run = await fixture(budget);
  await writeFuseFile(run.fs, '/out.tsv', original);
  budget.beforeReserve = bytes => { if (bytes === 2 * maxOutputBytes) throw refusal; };
  try {
    await assert.rejects(createTesseractCommand({ limits: { maxOutputBytes } }).execute({ ...run.context, args: ['input', 'out', 'txt', 'tsv'] }), error => error === refusal);
    await run.preserved();
    assert.deepEqual(await readFuseFile(run.fs, '/out.tsv'), original);
  } finally { await run.close(); }
});

test('fragmented reused stdin accounts for growth overlap and retains output through stdout', async () => {
  const budget = new Budget(), run = await fixture(budget);
  let growing = false, published = false;
  budget.beforeReserve = bytes => {
    if (bytes === 2048) {
      growing = true;
      assert.ok(budget.live >= 2048, 'old buffer and borrowed chunk remain charged during growth');
    }
  };
  try {
    const result = await createTesseractCommand({ limits: { maxOutputBytes } }).execute({ ...run.context,
      args: ['stdin', 'stdout', 'txt'],
      stdin: { async *[Symbol.asyncIterator]() {
        const chunk = new Uint8Array(1024);
        for (let start = 0; start < scan.length; start += chunk.length) {
          const count = Math.min(chunk.length, scan.length - start);
          chunk.set(scan.subarray(start, start + count));
          yield chunk.subarray(0, count);
        }
      } },
      stdout: { async write(bytes) {
        published = true;
        assert.ok(budget.live >= scan.length + 2 * maxOutputBytes);
        assert.equal(new TextDecoder().decode(bytes), 'HELLO WORLD 12345\n');
      } },
    });
    assert.equal(result.exitCode, 0, run.stderr);
    assert.ok(growing && published);
  } finally { await run.close(); }
});

for (const cancel of [false, true]) test(`stdin ${cancel ? 'cancellation' : 'failure'} releases partial input`, async () => {
  const budget = new Budget(), run = await fixture(budget), reason = new Error('input interrupted');
  let closed = false;
  try {
    const pending = createTesseractCommand().execute({ ...run.context, args: ['stdin', 'out', 'txt'], stdin: {
      async *[Symbol.asyncIterator]() {
        try {
          yield scan.subarray(0, 64);
          assert.ok(budget.live > 0);
          if (cancel) run.controller.abort(reason);
          throw reason;
        } finally { closed = true; }
      },
    } });
    if (cancel) await assert.rejects(pending, error => error === reason);
    else assert.equal((await pending).exitCode, 1);
    assert.ok(closed);
    await run.preserved();
  } finally { await run.close(); }
});

test('cleanup cancels native recognition before retiring its memory', async () => {
  const budget = new Budget(), run = await fixture(budget);
  let cleanup: Promise<void> | undefined;
  budget.beforeReserve = bytes => {
    if (bytes === 2 * maxOutputBytes) setImmediate(() => {
      assert.ok(budget.live >= 2 * maxOutputBytes);
      cleanup = Promise.resolve(run.cleanups[0]!());
    });
  };
  try {
    await assert.rejects(createTesseractCommand({ limits: { maxOutputBytes } }).execute(run.context), error => error instanceof DOMException && error.name === 'AbortError');
    await cleanup;
    await run.preserved();
  } finally { await run.close(); }
});

test('failed publication releases retained input and result buffers', async () => {
  const budget = new Budget(), run = await fixture(budget);
  try {
    const result = await createTesseractCommand({ limits: { maxOutputBytes } }).execute({ ...run.context,
      args: ['input', 'stdout', 'txt'], stdout: { async write() {
        assert.ok(budget.live >= scan.length + 2 * maxOutputBytes);
        throw new Error('sink failed');
      } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(run.stderr, /sink failed/);
    await run.preserved();
  } finally { await run.close(); }
});

for (const limits of [{ maxInputBytes: 1 }, { maxPixels: 1 }, { maxOutputBytes: 1 }]) {
  test(`engine limits still apply with a shared owner: ${JSON.stringify(limits)}`, async () => {
    const budget = new Budget(), run = await fixture(budget);
    try {
      assert.equal((await createTesseractCommand({ limits }).execute(run.context)).exitCode, 1);
      await run.preserved();
    } finally { await run.close(); }
  });
}
