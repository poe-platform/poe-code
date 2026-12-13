import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { openFuseFile, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { Budget } from './contracts.js';
import { createUnrtfCommand, renderRtf } from './index.js';
import fixtures from './codepage-fixtures.json' with { type: 'json' };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
async function* source(text: string) { yield encoder.encode(text); }

test('codepage fixtures coalesce ready text into one actual filesystem write', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of fixtures) {
      await writeFuseFile(fs, '/input.rtf', encoder.encode(fixture.rtf));
      const output = await openFuseFile(fs, '/output.txt', { flag: 'w' });
      const writes: number[] = [];
      const write = fs.write!.bind(fs);
      fs.write = async (...args) => { writes.push(args[3].length); return write(...args); };
      const carrier = createCommandArguments(['--text', '/input.rtf']);
      let offset = 0;
      const context = {
        command: 'unrtf', args: carrier.args, argumentValues: carrier,
        cwd: '/', env: {}, fs, signal: new AbortController().signal,
        stdin: source(''),
        stdout: { async write(bytes: Uint8Array) { offset += await fs.write!(output.ino, output.fh, BigInt(offset), bytes); } },
        stderr: { async write(bytes: Uint8Array) { assert.fail(decoder.decode(bytes)); } },
      } as unknown as CommandContext;
      try {
        assert.equal((await createUnrtfCommand().execute(context)).exitCode, 0);
      } finally {
        fs.write = write;
        await output.release();
      }
      assert.deepEqual(writes, [encoder.encode(fixture.text).length], fixture.name);
      assert.equal(decoder.decode(await readFuseFile(fs, '/output.txt')), fixture.text);
    }
  } finally { await fs.destroy(); }
});

test('mixed text admits exactly 188 bytes and preserves the 187-byte prefix on exhaustion', async () => {
  const fixture = fixtures.at(-1)!;
  assert.equal(encoder.encode(fixture.text).length, 188);
  for (const outputBytes of [188, 187]) {
    const chunks: Uint8Array[] = [];
    const run = async () => {
      for await (const bytes of renderRtf(source(fixture.rtf), {
        format: 'text', signal: new AbortController().signal, limits: { outputBytes },
      })) chunks.push(bytes);
    };
    if (outputBytes === 188) await run();
    else await assert.rejects(run, { code: 'E_LIMIT', resource: 'outputBytes' });
    assert.equal(decoder.decode(Buffer.concat(chunks)), fixture.text.slice(0, outputBytes === 188 ? undefined : -1));
  }
});

test('large escaped text streams with bounded storage and awaits the consumer', async () => {
  const options = { format: 'text' as const, signal: new AbortController().signal, limits: { retainedBytes: 20000 } };
  const budget = new Budget(options);
  let pulls = 0, closed = false;
  async function* input() {
    try {
      yield encoder.encode('{\\rtf1 ');
      for (let i = 0; i < 64; i++) { pulls++; yield encoder.encode("\\'e9".repeat(1024)); }
      yield encoder.encode('}');
    } finally { closed = true; }
  }
  let text = '', writes = 0;
  for await (const bytes of renderRtf(input(), options, budget)) {
    assert.ok(bytes.length <= 8192);
    if (writes++ === 0) assert.ok(pulls < 64, 'must publish before reading the whole document');
    const before = pulls;
    await setImmediate();
    assert.ok(pulls <= before + 1, 'at most the pending input pull may finish under backpressure');
    text += decoder.decode(bytes);
  }
  assert.equal(text, 'é'.repeat(64 * 1024));
  assert.ok(writes <= 130, `${writes} writes`);
  assert.equal(closed, true);
  budget.charge('retainedBytes', 20000, 0);
});

test('a pending hex digit publishes ready text before input resumes or fails', async () => {
  for (const fail of [false, true]) {
    let finish!: (value: IteratorResult<Uint8Array>) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<IteratorResult<Uint8Array>>((resolve, fail) => { finish = resolve; reject = fail; });
    const failure = new Error('input failed');
    let pulls = 0, closed = false;
    const input: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]() { return {
      next() {
        if (++pulls === 1) return Promise.resolve({ done: false as const, value: encoder.encode("{\\rtf1 \\'41\\'4") });
        if (pulls === 2) return pending;
        return Promise.resolve({ done: true as const, value: undefined });
      },
      async return() { closed = true; return { done: true as const, value: undefined }; },
    }; } };
    const output = renderRtf(input, { format: 'text', signal: new AbortController().signal });
    const first = await output.next();
    assert.equal(decoder.decode(first.value!), 'A');
    assert.equal(pulls, 2);
    if (fail) {
      reject(failure);
      await assert.rejects(output.next(), error => error === failure);
    } else {
      finish({ done: false, value: encoder.encode('2}') });
      assert.equal(decoder.decode((await output.next()).value!), 'B');
      assert.equal((await output.next()).done, true);
    }
    assert.equal(closed, true);
  }
});

test('cancellation interrupts a pending control and releases retained input', async () => {
  const controller = new AbortController();
  const options = { format: 'text' as const, signal: controller.signal, limits: { retainedBytes: 20000 } };
  const budget = new Budget(options);
  let retained = 0;
  const charge = budget.charge.bind(budget), release = budget.release.bind(budget);
  budget.charge = (resource, value, offset) => { charge(resource, value, offset); if (resource === 'retainedBytes') retained += value; };
  budget.release = (resource, value) => { release(resource, value); if (resource === 'retainedBytes') retained -= value; };
  let pulls = 0, closed = false;
  const input: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]() { return {
    next() {
      if (++pulls === 1) return Promise.resolve({ done: false as const, value: encoder.encode("{\\rtf1 \\'41\\'4") });
      return new Promise<IteratorResult<Uint8Array>>(() => {});
    },
    async return() { closed = true; return { done: true as const, value: undefined }; },
  }; } };
  const output = renderRtf(input, options, budget);
  assert.equal(decoder.decode((await output.next()).value!), 'A');
  const next = output.next();
  controller.abort();
  await assert.rejects(next, { code: 'E_CANCELLED' });
  assert.equal(closed, true);
  assert.equal(retained, 0);
});

test('ready escaped input still yields to timer cancellation', async () => {
  const controller = new AbortController();
  let closed = false, bytes = 0;
  async function* input() {
    try { yield encoder.encode('{\\rtf1 ' + "\\'e9".repeat(65536) + '}'); }
    finally { closed = true; }
  }
  const timer = setTimeout(() => controller.abort(), 0);
  try {
    await assert.rejects(async () => {
      for await (const chunk of renderRtf(input(), { format: 'text', signal: controller.signal })) bytes += chunk.length;
    }, { code: 'E_CANCELLED' });
  } finally { clearTimeout(timer); }
  assert.ok(bytes < 131072);
  assert.equal(closed, true);
});
