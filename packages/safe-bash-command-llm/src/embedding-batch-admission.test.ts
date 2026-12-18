import assert from 'node:assert/strict';
import test from 'node:test';
import { createLlmService } from './service.js';

const signal = new AbortController().signal;

test('embedding batches reject above the model limit before inspecting inputs or calling providers', async () => {
  let calls = 0;
  const service = createLlmService({ defaultModel: 'alias', providers: [{
    name: 'test', models: [{ id: 'embed', aliases: ['alias'], capabilities: ['embed'], embeddingBatchSize: 1 }],
    async *complete() {},
    async embed(request) { calls++; return { model: request.model, vectors: request.inputs.map(() => [1]) }; },
  }] });
  const inputs = ['x', 'y'];
  let reads = 0;
  Object.defineProperty(inputs, 0, { get() { reads++; return 'x'; } });
  await assert.rejects(service.embed({ inputs, options: {}, signal }), { name: 'RangeError', message: 'Model embed embedding batch limit exceeded (maximum 1 inputs)' });
  assert.equal(calls, 0);
  assert.equal(reads, 0);
  assert.deepEqual(await service.embed({ inputs: ['x'], options: {}, signal }), { model: 'embed', vectors: [[1]] });
  assert.equal(calls, 1);
});

test('streamed embedding batches reject before source reads and dispose each lease once', async () => {
  let calls = 0, reads = 0;
  const disposed = [0, 0];
  const inputs = disposed.map((_, index) => ({
    bytes: { async *[Symbol.asyncIterator]() { reads++; yield new Uint8Array([120]); } },
    async dispose() { disposed[index] = disposed[index]! + 1; },
  }));
  const service = createLlmService({ defaultModel: 'embed', providers: [{
    name: 'test', models: [{ id: 'embed', capabilities: ['embed'], embeddingBatchSize: 1 }],
    async *complete() {},
    async embedSources(request) {
      calls++;
      for (const source of request.inputs) for await (const ignoredChunk of source.bytes) { /* consume */ }
      return { model: request.model, vectors: request.inputs.map(() => [1]) };
    },
  }] });
  await assert.rejects(service.embedSources!({ inputs, options: {}, signal }), { name: 'RangeError', message: 'Model embed embedding batch limit exceeded (maximum 1 inputs)' });
  assert.equal(calls, 0);
  assert.equal(reads, 0);
  assert.deepEqual(disposed, [1, 1]);
  let acceptedDisposed = 0;
  const accepted = { bytes: { async *[Symbol.asyncIterator]() { reads++; yield new Uint8Array([120]); } }, async dispose() { acceptedDisposed++; } };
  assert.deepEqual(await service.embedSources!({ inputs: [accepted], options: {}, signal }), { model: 'embed', vectors: [[1]] });
  assert.equal(calls, 1);
  assert.equal(reads, 1);
  assert.equal(acceptedDisposed, 1);
});

test('embedding batches preserve models without a finite batch limit', async () => {
  for (const embeddingBatchSize of [undefined, Infinity]) {
    const service = createLlmService({ defaultModel: 'embed', providers: [{
      name: 'test', models: [{ id: 'embed', capabilities: ['embed'], ...(embeddingBatchSize === undefined ? {} : { embeddingBatchSize }) }],
      async *complete() {},
      async embed(request) { return { model: request.model, vectors: request.inputs.map(() => [1]) }; },
      async embedSources(request) { return { model: request.model, vectors: request.inputs.map(() => [1]) }; },
    }] });
    assert.deepEqual(await service.embed({ inputs: ['x', 'y'], options: {}, signal }), { model: 'embed', vectors: [[1], [1]] });
    const inputs = [0, 1].map(() => ({ bytes: { async *[Symbol.asyncIterator]() { yield new Uint8Array([120]); } }, async dispose() {} }));
    assert.deepEqual(await service.embedSources!({ inputs, options: {}, signal }), { model: 'embed', vectors: [[1], [1]] });
  }
});
