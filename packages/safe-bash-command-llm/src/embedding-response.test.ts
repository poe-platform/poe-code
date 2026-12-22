import assert from 'node:assert/strict';
import test from 'node:test';
import { createLlmService } from './service.js';
import type { LlmEmbeddingResponse } from './types.js';

for (const streamed of [false, true]) {
  test(`${streamed ? 'streamed' : 'materialized'} embeddings validate responses without copying vectors`, async t => {
    let response: LlmEmbeddingResponse = { model: 'embed', vectors: [[1, 2], [3, 4]], usage: { input: 2 }, metadata: { id: 'response' } };
    let disposed = 0;
    const service = createLlmService({ defaultModel: 'embed', providers: [{
      name: 'test', models: [{ id: 'embed', capabilities: ['embed'] }], async *complete() {},
      async embed() { return response; }, async embedSources() { return response; },
    }] });
    const inputs = [0, 1].map(() => ({ bytes: { async *[Symbol.asyncIterator]() {} }, async dispose() { disposed++; } }));
    const request = { options: {}, signal: new AbortController().signal };
    const run = () => streamed ? service.embedSources!({ ...request, inputs }) : service.embed({ ...request, inputs: ['a', 'b'] });
    const from = Array.from;
    const copies: unknown[] = [];
    const copying = t.mock.method(Array, 'from', (...args: Parameters<typeof Array.from>) => {
      if (args[0] === response.vectors || response.vectors.includes(args[0] as number[])) copies.push(args[0]);
      return from(...args);
    });
    assert.equal(await run(), response);
    copying.mock.restore();
    assert.deepEqual(copies, []);
    assert.equal(disposed, streamed ? 2 : 0);

    for (const invalid of [
      null, { model: 'other', vectors: [[1], [2]] }, { model: 'embed', vectors: {} },
      ...[[], [[1]], [[1], [2], [3]], new Array(2), [[1], new Array(1)], [[], []],
        [[1], [2, 3]], [[NaN], [1]], [[1], [Infinity]], [[-Infinity], [1]], [[1], ['1']], [[1], new Float64Array([2])],
      ].map(vectors => ({ model: 'embed', vectors })),
      ...[{ usage: null }, { usage: [] }, { metadata: true }, { metadata: [] }, { toolCalls: {} }, { toolCalls: [{ name: '' }] }]
        .map(metadata => ({ model: 'embed', vectors: [[1], [2]], ...metadata })),
    ]) {
      response = invalid as LlmEmbeddingResponse;
      const before: number = disposed;
      await assert.rejects(run(), TypeError);
      assert.equal(disposed - before, streamed ? 2 : 0);
    }
  });
}

test('embedding validation preserves custom array iterators and getter values', async () => {
  let response: LlmEmbeddingResponse;
  const service = createLlmService({ defaultModel: 'embed', providers: [{
    name: 'test', models: [{ id: 'embed', capabilities: ['embed'] }], async *complete() {}, async embed() { return response; },
  }] });
  const run = () => service.embed({ inputs: ['a'], options: {}, signal: new AbortController().signal });
  for (const outer of [false, true]) {
    let iterations = 0, iteratorReads = 0;
    const vector = [1];
    const vectors = [vector];
    Object.defineProperty(outer ? vectors : vector, Symbol.iterator, { get() {
      iteratorReads++;
      return function* () { iterations++; yield outer ? [NaN] : NaN; };
    } });
    response = { model: 'embed', vectors };
    await assert.rejects(run(), { message: 'Invalid embedding response' });
    assert.equal(iterations, 1);
    assert.equal(iteratorReads, 1);
  }

  class IteratedVector extends Array<number> {
    override *[Symbol.iterator](): Generator<number, undefined> { yield 1; }
  }
  response = { model: 'embed', vectors: [IteratedVector.of(NaN)] };
  assert.equal(await run(), response);

  let reads = 0, rowReads = 0;
  const vector = [1, 2];
  Object.defineProperty(vector, 0, { get() { reads++; vector[1] = 3; return 1; } });
  Object.defineProperty(vector, 1, { get() { reads++; return 3; }, set() {} });
  const vectors = [vector];
  Object.defineProperty(vectors, 0, { get() { rowReads++; return vector; } });
  response = { model: 'embed', vectors };
  assert.equal(await run(), response);
  assert.equal(reads, 2);
  assert.equal(rowReads, 2);

  const failure = new Error('component getter');
  Object.defineProperty(vector, 0, { get() { return NaN; } });
  Object.defineProperty(vector, 1, { get() { throw failure; } });
  await assert.rejects(run(), error => error === failure);
});
