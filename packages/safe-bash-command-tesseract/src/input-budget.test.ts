import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts/command';
import { InputByteBudget } from 'safe-bash-contracts/io';
import { createTesseractCommand } from './index.js';

const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
const original = new TextEncoder().encode('original');

async function fixture(input: string, inputBudget: NonNullable<CommandContext['inputBudget']>) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', image);
  await writeFuseFile(fs, '/out.txt', original);
  const context: CommandContext = {
    command: 'tesseract', args: [input, 'out', 'txt'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { yield image.subarray(0, 100); yield image.subarray(100); })(),
    stdout: { async write() { assert.fail('output must stay in the virtual file'); } },
    stderr: { async write() {} }, inputBudget,
  };
  return context;
}

for (const input of ['input', 'stdin']) {
  for (const maximum of [1, image.length - 1, image.length]) {
    test(`${input} honors the inherited ${maximum}-byte image allowance`, async () => {
      const sentinel = new Error('owner refused image input');
      const totals: number[] = [];
      const context = await fixture(input, {
        maxBytes: maximum,
        check(total) { totals.push(total); if (total > maximum) throw sentinel; },
      });
      try {
        if (maximum < image.length) {
          await assert.rejects(async () => createTesseractCommand().execute(context), error => error === sentinel);
          assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
          assert.ok(totals.at(-1)! > maximum);
        } else {
          assert.equal((await createTesseractCommand().execute(context)).exitCode, 0);
          assert.equal(totals.at(-1), image.length);
          assert.match(new TextDecoder().decode(await readFuseFile(context.fs, '/out.txt')), /HELLO WORLD/);
        }
      } finally { await context.fs.destroy(); }
    });
  }

  test(`${input} preserves an owner refusal below its advertised ceiling`, async () => {
    const sentinel = new Error('owner refused admission');
    const context = await fixture(input, { maxBytes: image.length * 2, check() { throw sentinel; } });
    try {
      await assert.rejects(async () => createTesseractCommand().execute(context), error => error === sentinel);
      assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
    } finally { await context.fs.destroy(); }
  });

  test(`${input} is not charged twice when its caller already accounts for reads`, async () => {
    const totals: number[] = [];
    const context = await fixture(input, {
      maxBytes: image.length,
      check(total) { totals.push(total); assert.ok(total <= image.length); },
    });
    try {
      const result = await new InputByteBudget(image.length, context.inputBudget).run(context,
        async limited => createTesseractCommand().execute(limited));
      assert.equal(result.exitCode, 0);
      assert.equal(totals.at(-1), image.length);
    } finally { await context.fs.destroy(); }
  });

  for (const maximum of [image.length - 1, image.length]) {
    test(`${input} retains its independent local ${maximum}-byte limit`, async () => {
      const context = await fixture(input, { maxBytes: image.length * 2, check() {} });
      try {
        const result = await createTesseractCommand({ limits: { maxInputBytes: maximum } }).execute(context);
        assert.equal(result.exitCode, maximum === image.length ? 0 : 1);
        if (maximum < image.length) assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
      } finally { await context.fs.destroy(); }
    });
  }
}

for (const short of [true, false]) {
  test(`image lists share the inherited allowance with their images (${short ? 'short' : 'exact'})`, async () => {
    const list = new TextEncoder().encode('input\ninput\n');
    const maximum = list.length + image.length * 2 - Number(short);
    const sentinel = new Error('owner refused listed image');
    const totals: number[] = [];
    const context = await fixture('stdin', {
      maxBytes: maximum,
      check(total) { totals.push(total); if (total > maximum) throw sentinel; },
    });
    try {
      const execute = async () => createTesseractCommand().execute({ ...context, stdin: toByteSource(list) });
      if (short) {
        await assert.rejects(execute, error => error === sentinel);
        assert.deepEqual(await readFuseFile(context.fs, '/out.txt'), original);
      } else assert.equal((await execute()).exitCode, 0);
      assert.equal(totals.at(-1), list.length + image.length * 2);
    } finally { await context.fs.destroy(); }
  });
}
