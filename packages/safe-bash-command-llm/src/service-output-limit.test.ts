import assert from 'node:assert/strict';
import test from 'node:test';
import { createLlmService } from './service.js';

const input = { prompt: 'hello', attachments: [], options: {}, signal: new AbortController().signal };

for (const chunk of ['abc', '€', new Uint8Array([1, 2, 3])]) {
  const outputType = typeof chunk === 'string' ? 'text/plain' : 'application/octet-stream';
  for (const maxOutputBytes of [2, 3, Infinity, undefined]) {
    test(`complete admits ${typeof chunk === 'string' ? chunk : 'binary'} at ${maxOutputBytes} bytes`, async () => {
      let retired = 0;
      const metadata = { usage: { output: 1 }, metadata: { id: 'response' } };
      const service = createLlmService({ defaultModel: 'm', providers: [{
        name: 'mock', models: [{ id: 'm', outputType }],
        async *complete() { try { yield chunk; return metadata; } finally { retired++; } },
      }] });
      const iterator = service.complete({ ...input, ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) })[Symbol.asyncIterator]();
      if (maxOutputBytes === 2) {
        await assert.rejects(iterator.next(), /LLM output byte limit exceeded/);
        assert.equal((await iterator.next()).done, true);
      } else {
        assert.deepEqual(await iterator.next(), { done: false, value: chunk });
        const result = await iterator.next();
        assert.equal(result.done, true);
        assert.equal(result.value, metadata);
      }
      assert.equal(retired, 1);
    });
  }
}

for (const chunks of [['a', 'é', '😀'], [new Uint8Array([1]), new Uint8Array([2, 3]), new Uint8Array([4, 5, 6, 7])]]) {
  test(`complete counts aggregate ${typeof chunks[0]} bytes before publishing the next chunk`, async () => {
    let retired = 0;
    const service = createLlmService({ defaultModel: 'm', providers: [{
      name: 'mock', models: [{ id: 'm', outputType: typeof chunks[0] === 'string' ? 'text/plain' : 'application/octet-stream' }],
      async *complete() { try { yield* chunks; } finally { retired++; } },
    }] });
    const iterator = service.complete({ ...input, maxOutputBytes: 6 })[Symbol.asyncIterator]();
    assert.deepEqual(await iterator.next(), { done: false, value: chunks[0] });
    assert.deepEqual(await iterator.next(), { done: false, value: chunks[1] });
    await assert.rejects(iterator.next(), /LLM output byte limit exceeded/);
    assert.equal(retired, 1);
  });
}

test('complete rejects invalid limits before calling the provider and accepts empty output at zero', async () => {
  let calls = 0;
  const service = createLlmService({ defaultModel: 'm', providers: [{
    name: 'mock', models: [{ id: 'm' }], complete() { calls++; return (async function* () {})(); },
  }] });
  for (const maxOutputBytes of [-1, NaN, 1.5, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(async () => { for await (const ignoredChunk of service.complete({ ...input, maxOutputBytes })) { /* consume */ } }, /Invalid LLM output limit/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await service.complete({ ...input, maxOutputBytes: 0 })[Symbol.asyncIterator]().next(), { done: true, value: undefined });
  assert.equal(calls, 1);
});

test('complete retires the provider once on early return', async () => {
  let retired = 0;
  const service = createLlmService({ defaultModel: 'm', providers: [{
    name: 'mock', models: [{ id: 'm' }], async *complete() { try { yield 'a'; yield 'b'; } finally { retired++; } },
  }] });
  for await (const ignoredChunk of service.complete(input)) break;
  assert.equal(retired, 1);
});

test('complete cancels a stalled provider read and retires it once', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled completion');
  let retired = 0;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const service = createLlmService({ defaultModel: 'm', providers: [{
    name: 'mock', models: [{ id: 'm' }], complete() {
      return { [Symbol.asyncIterator]() { return {
        next() { started(); return new Promise<IteratorResult<string>>(() => {}); },
        async return() { retired++; return { done: true as const, value: undefined }; },
      }; } };
    },
  }] });
  const iterator = service.complete({ ...input, signal: controller.signal })[Symbol.asyncIterator]();
  const next = iterator.next();
  await reading;
  controller.abort(reason);
  await assert.rejects(next, error => error === reason);
  assert.equal(retired, 1);
});
