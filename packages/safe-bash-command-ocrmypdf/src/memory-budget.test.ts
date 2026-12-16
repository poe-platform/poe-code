import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { createOcrmypdfCommand, type OcrmypdfCommandsOptions } from './index.js';

const scan = await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url));
const model = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
const keepPdf = Uint8Array.of(0, 255, 12, 34), keepText = Uint8Array.of(254, 0, 19);
const maxOutputBytes = 1024 * 1024;

class Budget {
  live = 0;
  peak = 0;
  requests: number[] = [];
  beforeReserve?: (bytes: number) => void;
  constructor(readonly limit: number) {}
  reserve(bytes: number) {
    this.beforeReserve?.(bytes);
    this.requests.push(bytes);
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
    if (this.live + bytes > this.limit) throw new Error('caller working-memory limit');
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
  await writeFuseFile(fs, '/scan.pdf', scan);
  await writeFuseFile(fs, '/result.pdf', keepPdf);
  await writeFuseFile(fs, '/result.txt', keepText);
  const controller = new AbortController(), cleanups: (() => void | Promise<void>)[] = [];
  let stderr = '', stdout = 0;
  const context: CommandContext = {
    // Ordinary PDF keeps byte comparisons independent of archival document IDs.
    command: 'ocrmypdf', args: ['--output-type', 'pdf', 'scan.pdf', 'result.pdf', '--sidecar', 'result.txt'],
    fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(scan),
    ...(memoryBudget ? { memoryBudget } : {}),
    stdout: { async write(bytes) { stdout += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    registerCleanup(close) { cleanups.push(close); },
  };
  return {
    fs, context, controller, cleanups,
    async execute(options: OcrmypdfCommandsOptions = {}) {
      const result = await createOcrmypdfCommand({ ...options, limits: { maxOutputBytes, ...options.limits } }).execute(context);
      return { ...result, stderr, stdout };
    },
    async preserved() {
      assert.deepEqual(await readFuseFile(fs, '/result.pdf'), keepPdf);
      assert.deepEqual(await readFuseFile(fs, '/result.txt'), keepText);
      assert.equal(stdout, 0);
    },
    async close() {
      for (const cleanup of cleanups) await cleanup();
      assert.equal(memoryBudget?.live ?? 0, 0);
      await fs.destroy();
    },
  };
}

for (const input of ['scan.pdf', '-']) for (const limit of [0, 1, 32768]) {
  test(`${input}: zero/tiny shared budget ${limit} preserves both destinations`, async () => {
    const budget = new Budget(limit), run = await fixture(budget);
    try {
      const result = await createOcrmypdfCommand({ limits: { maxOutputBytes } }).execute({ ...run.context, args: [input, 'result.pdf', '--sidecar', 'result.txt'] });
      assert.notEqual(result.exitCode, 0);
      assert.ok(budget.requests.length > 0);
      await run.preserved();
    } finally { await run.close(); }
  });
}

test('sufficient admission preserves exact unbudgeted output and releases all reservations', async () => {
  const budget = new Budget(8 * 1024 * 1024), run = await fixture(budget), baseline = await fixture();
  try {
    assert.equal((await baseline.execute()).exitCode, 0);
    assert.equal((await run.execute()).exitCode, 0);
    assert.ok(budget.peak >= maxOutputBytes * 4, 'admit the native output envelope before OCR');
    assert.equal(budget.live, 0);
    for (const path of ['/result.pdf', '/result.txt']) assert.deepEqual(await readFuseFile(run.fs, path), await readFuseFile(baseline.fs, path));
    assert.equal(new TextDecoder().decode(await readFuseFile(run.fs, '/result.txt')), 'HELLO WORLD 12345\n');
    assert.equal((await readFuseDirectory(run.fs, '/')).length, 3, 'no staging files remain');
  } finally { await run.close(); await baseline.close(); }
});

for (const fromFile of [false, true]) test(`model ${fromFile ? 'file' : 'SDK bytes'} shares admission`, async () => {
  const budget = new Budget(16 * 1024 * 1024), run = await fixture(budget);
  try {
    const options = fromFile ? {} : { models: { eng: model } };
    if (fromFile) await writeFuseFile(run.fs, '/eng.traineddata', model);
    const context = { ...run.context, args: [...run.context.args, ...(fromFile ? ['--tessdata-dir', '/'] : [])] };
    const command = createOcrmypdfCommand({ ...options, limits: { maxOutputBytes } });
    const sibling = budget.reserve(15 * 1024 * 1024);
    assert.notEqual((await command.execute(context)).exitCode, 0);
    assert.equal(budget.live, 15 * 1024 * 1024);
    await run.preserved();
    sibling();
    assert.equal((await command.execute(context)).exitCode, 0);
    assert.ok(budget.peak >= model.length * 2, 'model ownership and bridge copy are charged');
  } finally { await run.close(); }
});

test('sidecar rejection occurs before either destination is replaced', async () => {
  const budget = new Budget(8 * 1024 * 1024), run = await fixture(budget);
  budget.beforeReserve = bytes => { if (bytes === 18) throw new Error('sidecar admission rejected'); };
  try {
    const result = await run.execute();
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /sidecar admission rejected/);
    await run.preserved();
  } finally { await run.close(); }
});

for (const cancel of [false, true]) test(`stdin ${cancel ? 'cancellation' : 'failure'} releases collected memory`, async () => {
  const budget = new Budget(8 * 1024 * 1024), run = await fixture(budget), reason = new Error('input interrupted');
  let closed = false;
  try {
    const pending = createOcrmypdfCommand().execute({ ...run.context, args: ['-', 'result.pdf', '--sidecar', 'result.txt'], stdin: {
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
    else assert.notEqual((await pending).exitCode, 0);
    assert.ok(closed);
    await run.preserved();
  } finally { await run.close(); }
});

test('cleanup cancels and drains real native OCR before releasing admission', async () => {
  const budget = new Budget(8 * 1024 * 1024), run = await fixture(budget);
  let cleanup: Promise<void> | undefined;
  budget.beforeReserve = bytes => {
    if (bytes === 4 * maxOutputBytes) {
      setImmediate(() => { cleanup = Promise.resolve(run.cleanups[0]!()); });
    }
  };
  try {
    await assert.rejects(run.execute(), error => error instanceof DOMException && error.name === 'AbortError');
    await cleanup;
    await run.preserved();
  } finally { await run.close(); }
});

test('fragmented stdin growth and text-only stdout use the same shared admission', async () => {
  const budget = new Budget(8 * 1024 * 1024), run = await fixture(budget);
  const output: Uint8Array[] = [];
  try {
    const result = await createOcrmypdfCommand({ limits: { maxOutputBytes } }).execute({
      ...run.context, args: ['-', 'result.pdf', '--output-type', 'none', '--sidecar', '-'],
      stdin: { async *[Symbol.asyncIterator]() {
        const chunk = new Uint8Array(1000);
        for (let start = 0; start < scan.length; start += chunk.length) {
          const length = Math.min(chunk.length, scan.length - start);
          chunk.set(scan.subarray(start, start + length));
          yield chunk.subarray(0, length);
        }
      } },
      stdout: { async write(bytes) { assert.ok(budget.live > 0); output.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(Buffer.concat(output)), 'HELLO WORLD 12345\n');
    await run.preserved();
    assert.equal(budget.live, 0);
  } finally { await run.close(); }
});

test('a sibling cannot spend reservations held by an OCR command publishing stdout', async () => {
  const budget = new Budget(6 * 1024 * 1024), first = await fixture(budget), second = await fixture(budget);
  let publishing!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { publishing = resolve; });
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  const pending = createOcrmypdfCommand({ limits: { maxOutputBytes } }).execute({ ...first.context, args: ['scan.pdf', '-'],
    stdout: { async write() { publishing(); await resumed; } },
  });
  try {
    await Promise.race([started, pending.then(() => assert.fail('did not reach stdout'))]);
    const held = budget.live;
    assert.ok(held > 4 * maxOutputBytes);
    assert.notEqual((await second.execute()).exitCode, 0);
    assert.equal(budget.live, held);
    await second.preserved();
    resume();
    assert.equal((await pending).exitCode, 0);
    assert.equal(budget.live, 0);
    assert.equal((await second.execute()).exitCode, 0);
  } finally { resume(); await pending; await first.close(); await second.close(); }
});

for (const limits of [{ maxInputBytes: 1 }, { maxModelBytes: 1 }, { maxPixels: 1 }, { maxOutputBytes: 1 }]) {
  test(`native/input limits still preserve both destinations: ${JSON.stringify(limits)}`, async () => {
    const budget = new Budget(16 * 1024 * 1024), run = await fixture(budget);
    try {
      assert.notEqual((await run.execute({ limits, ...('maxModelBytes' in limits ? { models: { eng: model } } : {}) })).exitCode, 0);
      await run.preserved();
    } finally { await run.close(); }
  });
}

test('sidecar collisions fail before reading or allocating OCR input', async () => {
  const budget = new Budget(0), run = await fixture(budget);
  try {
    for (const sidecar of ['result.pdf', 'scan.pdf']) {
      assert.notEqual((await createOcrmypdfCommand().execute({ ...run.context, args: ['scan.pdf', 'result.pdf', '--sidecar', sidecar] })).exitCode, 0);
    }
    assert.equal(budget.requests.length, 0);
    await run.preserved();
    assert.deepEqual(await readFuseFile(run.fs, '/scan.pdf'), new Uint8Array(scan));
  } finally { await run.close(); }
});
