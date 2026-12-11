import assert from "node:assert/strict";
import test from "node:test";
import { createFetchTransport } from "./fetch-transport.js";

const request = () => ({ url: "https://example.test/", method: "GET", headers: [], signal: new AbortController().signal });

test("Fetch disposal cancels its owned reader and settles a synthetic pending read", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = 0;
  const source = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel() { cancelled++; },
  });
  let fetchSignal: AbortSignal | undefined;
  const transport = createFetchTransport({ fetch: async input => {
    fetchSignal = (input as Request).signal;
    return new Response(source);
  } });
  const response = await transport(request());
  const pending = response.body[Symbol.asyncIterator]().next();
  try {
    await response.dispose();
    assert.equal(cancelled, 1);
    assert.equal(fetchSignal?.aborted, true);
    assert.equal((await pending).done, true);
    assert.equal(source.locked, false);
    await response.dispose();
    assert.equal(cancelled, 1);
  } finally {
    if (cancelled === 0) controller.close();
    await pending;
  }
});

test("Fetch concurrent disposal shares completion until reader cancellation finishes", async () => {
  let cancelled = 0;
  let finish!: () => void;
  let started!: () => void;
  const cancelling = new Promise<void>(resolve => { started = resolve; });
  const source = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled++;
      started();
      return new Promise<void>(resolve => { finish = resolve; });
    },
  });
  const transport = createFetchTransport({ fetch: async () => new Response(source) });
  const response = await transport(request());
  const first = response.dispose();
  const second = response.dispose();
  assert.equal(first, second);
  await cancelling;
  let disposed = false;
  void second.then(() => { disposed = true; });
  await Promise.resolve();
  assert.equal(disposed, false);
  assert.equal(source.locked, true);
  finish();
  await Promise.all([first, second]);
  assert.equal(source.locked, false);
  assert.equal(cancelled, 1);
});

test("Fetch disposal cancels and unlocks an untouched response body", async () => {
  let cancelled = 0;
  const source = new ReadableStream<Uint8Array>({ cancel() { cancelled++; } });
  const transport = createFetchTransport({ fetch: async () => new Response(source) });
  const response = await transport(request());
  await response.dispose();
  await response.dispose();
  assert.equal(cancelled, 1);
  assert.equal(source.locked, false);
});

test("Fetch early iterator return cancels and unlocks the remaining response body", async () => {
  let cancelled = 0;
  const bytes = new TextEncoder().encode("first");
  const source = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); },
    cancel() { cancelled++; },
  });
  const transport = createFetchTransport({ fetch: async () => new Response(source) });
  const response = await transport(request());
  for await (const chunk of response.body) {
    assert.deepEqual(chunk, bytes);
    break;
  }
  assert.equal(cancelled, 1);
  assert.equal(source.locked, false);
  await response.dispose();
  assert.equal(cancelled, 1);
});

test("Fetch completed response keeps its bytes and releases its lock without cancelling the source", async () => {
  let cancelled = 0;
  const bytes = new TextEncoder().encode("complete");
  const source = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); controller.close(); },
    cancel() { cancelled++; },
  });
  const transport = createFetchTransport({ fetch: async () => new Response(source) });
  const response = await transport(request());
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) chunks.push(chunk);
  assert.deepEqual(chunks, [bytes]);
  assert.equal(source.locked, false);
  await response.dispose();
  assert.equal(cancelled, 0);
});

test("Fetch disposal tolerates a missing body and a rejected cancellation", async () => {
  const source = new ReadableStream<Uint8Array>({ cancel() { throw new Error("cancel failed"); } });
  for (const body of [null, source]) {
    const transport = createFetchTransport({ fetch: async () => new Response(body) });
    const response = await transport(request());
    await response.dispose();
    await response.dispose();
    assert.equal(body?.locked ?? false, false);
  }
});

test("Fetch registered cleanup aborts before headers and retires a late synthetic response", async () => {
  let cleanup!: () => void | Promise<void>;
  let release!: (response: Response) => void;
  let started!: () => void;
  let fetchSignal: AbortSignal | undefined;
  const invoked = new Promise<void>(resolve => { started = resolve; });
  const transport = createFetchTransport({ fetch: async input => {
    fetchSignal = (input as Request).signal;
    started();
    return new Promise<Response>(resolve => { release = resolve; });
  } });
  const pending = transport({ ...request(), registerCleanup(dispose) { cleanup = dispose; } });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await invoked;
  await cleanup();
  await rejected;
  assert.equal(fetchSignal?.aborted, true);
  let cancelled = 0;
  let retired!: () => void;
  const retirement = new Promise<void>(resolve => { retired = resolve; });
  const source = new ReadableStream<Uint8Array>({ cancel() { cancelled++; retired(); } });
  release(new Response(source));
  await retirement;
  await cleanup();
  assert.equal(cancelled, 1);
  assert.equal(source.locked, false);
});
