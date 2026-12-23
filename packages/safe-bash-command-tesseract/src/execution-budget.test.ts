import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { createTesseractCommand } from './index.js';

async function fixture(input: string, output = 'out') {
  const fs = createMemoryFuseFileSystem();
  const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  const original = new TextEncoder().encode('original');
  await writeFuseFile(fs, '/input', image);
  await writeFuseFile(fs, '/out.txt', original);
  const writes = { stdout: '', stderr: '' };
  const context: CommandContext = {
    command: 'tesseract', args: [input, output, 'txt'], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(image),
    stdout: { async write(bytes) { writes.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { writes.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, writes, original };
}

for (const input of ['input', 'stdin']) {
  test(`${input}: owner refusal at entry preserves the destination and reason`, async () => {
    const { context, writes, original } = await fixture(input);
    const reason = new Error('owner refused entry');
    let checks = 0;
    try {
      await assert.rejects(async () => createTesseractCommand().execute({
        ...context,
        checkBudget() { if (++checks === 1) throw reason; },
      }), error => error === reason);
      assert.equal(checks, 1, 'do not call the owner again to classify its refusal');
      assert.deepEqual(writes, { stdout: '', stderr: '' });
      assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
    } finally { await context.fs.destroy(); }
  });
}

test('owner refusal after acquiring input stops recognition and publication', async () => {
  const { context, writes, original } = await fixture('stdin');
  const reason = { owner: 'exhausted after input' };
  let acquired = false;
  try {
    await assert.rejects(async () => createTesseractCommand().execute({
      ...context,
      stdin: { async *[Symbol.asyncIterator]() { yield* context.stdin; acquired = true; } },
      checkBudget() { if (acquired) throw reason; },
    }), error => error === reason);
    assert.equal(acquired, true);
    assert.deepEqual(writes, { stdout: '', stderr: '' });
    assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
  } finally { await context.fs.destroy(); }
});

test('owner refusal before publication preserves files and suppresses streams', async () => {
  const allowed = await fixture('stdin', 'stdout');
  let checks = 0, publicationCheck = 0;
  try {
    const result = await createTesseractCommand().execute({
      ...allowed.context,
      checkBudget() { checks++; },
      stdout: { async write(bytes) {
        publicationCheck ||= checks;
        await allowed.context.stdout.write(bytes);
      } },
      stderr: { async write(bytes) {
        publicationCheck ||= checks;
        await allowed.context.stderr.write(bytes);
      } },
    });
    assert.equal(result.exitCode, 0, allowed.writes.stderr);
    assert.equal(allowed.writes.stdout, 'HELLO WORLD 12345\n');
    assert.ok(publicationCheck > 1, 'recognition must recheck the owner before publication');
  } finally { await allowed.context.fs.destroy(); }

  for (const [input, output] of [['input', 'out'], ['stdin', 'out'], ['stdin', 'stdout']] as const) {
    const { context, writes, original } = await fixture(input, output);
    const reason = new Error('owner refused publication');
    let current = 0;
    try {
      await assert.rejects(async () => createTesseractCommand().execute({
        ...context,
        checkBudget() { if (++current === publicationCheck) throw reason; },
      }), error => error === reason);
      assert.equal(current, publicationCheck);
      assert.deepEqual(writes, { stdout: '', stderr: '' });
      assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
    } finally { await context.fs.destroy(); }
  }
});

test('an accepting owner preserves cooperative cancellation and cleanup', async () => {
  const { context, writes, original } = await fixture('stdin');
  const controller = new AbortController();
  const reason = new Error('cancelled during input');
  let cleanup: (() => void | Promise<void>) | undefined;
  try {
    await assert.rejects(async () => createTesseractCommand().execute({
      ...context, signal: controller.signal, checkBudget() {},
      registerCleanup(callback) { cleanup = callback; },
      stdin: { async *[Symbol.asyncIterator]() { controller.abort(reason); yield new Uint8Array(); } },
    }), error => error === reason);
    await cleanup?.();
    assert.deepEqual(writes, { stdout: '', stderr: '' });
    assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
  } finally { await context.fs.destroy(); }
});

test('an accepting owner retains the native recognition timeout', async () => {
  const { context, writes, original } = await fixture('stdin');
  let checks = 0;
  try {
    const result = await createTesseractCommand({ limits: { timeoutMs: 1 } }).execute({
      ...context, checkBudget() { checks++; },
    });
    assert.equal(result.exitCode, 1);
    assert.match(writes.stderr, /deadline|timed out|timeout/i);
    assert.ok(checks > 1);
    assert.equal(writes.stdout, '');
    assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
  } finally { await context.fs.destroy(); }
});
