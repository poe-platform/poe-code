import assert from 'node:assert/strict';
import test from 'node:test';
import { createLlmService } from './service.js';

const input = { prompt: 'hello', attachments: [], options: {}, signal: new AbortController().signal };

for (const failure of [new Error('provider failure'), undefined]) {
  test(`stream preserves provider rejection ${String(failure)} when cleanup fails`, async () => {
    let retired = 0;
    const service = createLlmService({ defaultModel: 'chat', providers: [{
      name: 'mock', models: [{ id: 'chat' }], complete() {
        return { [Symbol.asyncIterator]() { return {
          async next(): Promise<IteratorResult<string>> { throw failure; },
          async return(): Promise<IteratorResult<string>> { retired++; throw new Error('cleanup failure'); },
        }; } };
      },
    }] });
    const iterator = service.stream(input)[Symbol.asyncIterator]();
    await assert.rejects(iterator.next(), error => Object.is(error, failure));
    assert.equal((await iterator.next()).done, true);
    assert.equal(retired, 1);
  });
}

test('stream preserves the output quota error when cleanup fails', async t => {
  const failure = new RangeError('LLM output byte limit exceeded');
  const rangeError = t.mock.method(globalThis, 'RangeError', function (message: string) {
    assert.equal(message, failure.message);
    return failure;
  });
  let retired = 0;
  const service = createLlmService({ defaultModel: 'chat', providers: [{
    name: 'mock', models: [{ id: 'chat' }], complete() {
      return { [Symbol.asyncIterator]() { return {
        async next() { return { done: false as const, value: 'ab' }; },
        async return(): Promise<IteratorResult<string>> { retired++; throw new Error('cleanup failure'); },
      }; } };
    },
  }] });
  const iterator = service.stream({ ...input, maxOutputBytes: 1 })[Symbol.asyncIterator]();
  await assert.rejects(iterator.next(), error => error === failure);
  assert.equal(rangeError.mock.callCount(), 1);
  assert.equal((await iterator.next()).done, true);
  assert.equal(retired, 1);
});

test('stream surfaces cleanup failure on early return and retires only once', async () => {
  const failure = new Error('cleanup failure');
  let retired = 0;
  const service = createLlmService({ defaultModel: 'chat', providers: [{
    name: 'mock', models: [{ id: 'chat' }], complete() {
      return { [Symbol.asyncIterator]() { return {
        async next() { return { done: false as const, value: 'a' }; },
        async return(): Promise<IteratorResult<string>> { retired++; throw failure; },
      }; } };
    },
  }] });
  const iterator = service.stream(input)[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.next(), { done: false, value: { type: 'text', text: 'a' } });
  await assert.rejects(iterator.return!(), error => error === failure);
  assert.equal((await iterator.return!()).done, true);
  assert.equal(retired, 1);
});

test('stream cancellation preserves its reason when pending provider cleanup rejects', async () => {
  const controller = new AbortController();
  const failure = new Error('cancelled');
  let started!: () => void;
  let rejectRead!: (error: Error) => void;
  let rejectCleanup!: (error: Error) => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const providerRead = new Promise<IteratorResult<string>>((resolve, reject) => { rejectRead = reject; });
  const cleanup = new Promise<IteratorResult<string>>((resolve, reject) => { rejectCleanup = reject; });
  let retired = 0;
  const service = createLlmService({ defaultModel: 'chat', providers: [{
    name: 'mock', models: [{ id: 'chat' }], complete() {
      return { [Symbol.asyncIterator]() { return {
        next() { started(); return providerRead; },
        return() { retired++; return cleanup; },
      }; } };
    },
  }] });
  const iterator = service.stream({ ...input, signal: controller.signal })[Symbol.asyncIterator]();
  const next = iterator.next();
  await reading;
  controller.abort(failure);
  await assert.rejects(next, error => error === failure);
  assert.equal(retired, 1);
  rejectRead(new Error('late provider failure'));
  rejectCleanup(new Error('late cleanup failure'));
  assert.equal((await iterator.next()).done, true);
  assert.equal(retired, 1);
});
