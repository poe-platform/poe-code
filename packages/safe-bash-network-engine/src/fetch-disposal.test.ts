import assert from "node:assert/strict";
import test from "node:test";
import { CurlError } from "./types.js";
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

for (const method of ["GET", "HEAD", "get", "head"]) test(`Fetch rejects ${method} uploads before acquiring the producer`, async () => {
  let acquired = 0, pulled = 0, returned = 0, fetched = 0;
  const transport = createFetchTransport({ fetch: async () => { fetched++; return new Response("unexpected"); } });
  await assert.rejects(transport({ ...request(), method, body: {
    [Symbol.asyncIterator]() {
      acquired++;
      return {
        async next() { pulled++; return { done: false, value: new Uint8Array([1]) }; },
        async return() { returned++; return { done: true, value: undefined }; },
      };
    },
  } }), error => error instanceof CurlError && error.exitCode === 2 && error.message.includes("request bodies"));
  assert.deepEqual({ acquired, pulled, returned, fetched }, { acquired: 0, pulled: 0, returned: 0, fetched: 0 });
});

for (const invalid of [{ method: "bad method" }, { headers: [["bad header", "value"]] as [string, string][] }]) {
  test(`Fetch construction failure retires its upload: ${JSON.stringify(invalid)}`, async () => {
    let pulled = 0, returned = 0, fetched = 0;
    let cleanup: (() => void | Promise<void>) | undefined;
    const transport = createFetchTransport({ fetch: async () => { fetched++; return new Response("unexpected"); } });
    await assert.rejects(transport({ ...request(), method: "POST", ...invalid, body: {
      [Symbol.asyncIterator]() {
        return {
          async next() { pulled++; return { done: false, value: new Uint8Array([1]) }; },
          async return() { returned++; throw new Error("cleanup failed"); },
        };
      },
    }, registerCleanup(dispose) { cleanup = dispose; } }), TypeError);
    assert.deepEqual({ pulled, returned, fetched }, { pulled: 0, returned: 1, fetched: 0 });
    await cleanup?.();
    assert.equal(returned, 1);
  });
}

test("Fetch POST preserves upload bytes and finalizes its producer", async () => {
  let finalized = 0;
  const transport = createFetchTransport({ fetch: async input => {
    assert.equal((input as Request).method, "POST");
    assert.equal(await (input as Request).text(), "upload");
    return new Response("accepted", { status: 201 });
  } });
  const response = await transport({ ...request(), method: "POST", body: (async function* () {
    try { yield new TextEncoder().encode("upload"); }
    finally { finalized++; }
  })() });
  assert.equal(response.status, 201);
  let output = "";
  for await (const bytes of response.body) output += new TextDecoder().decode(bytes);
  assert.equal(output, "accepted");
  await response.dispose();
  assert.equal(finalized, 1);
});

test("Fetch rejection retires a partially consumed upload without outer cleanup", async () => {
  let finalized = 0;
  const failure = new Error("fetch failed");
  const transport = createFetchTransport({ fetch: async input => {
    const reader = (input as Request).body!.getReader();
    assert.deepEqual((await reader.read()).value, new Uint8Array([1]));
    reader.releaseLock();
    throw failure;
  } });
  await assert.rejects(transport({ ...request(), method: "POST", body: (async function* () {
    try { yield new Uint8Array([1]); yield new Uint8Array([2]); }
    finally { finalized++; }
  })() }), error => error === failure);
  assert.equal(finalized, 1);
});
