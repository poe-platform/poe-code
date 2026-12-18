import assert from "node:assert/strict";
import { test } from "node:test";
import { createBytePipe, writeText } from "./io.js";
import { createOutputOperation } from "./output.js";

const sliceLength = 16_384;

test("large text stops encoding after the first rejected bounded write", async context => {
  const text = "hostname".repeat(128 * 1024);
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const failure = new Error("closed sink");
  const chunks: Uint8Array[] = [];
  await assert.rejects(writeText({ async write(chunk) { chunks.push(chunk); throw failure; } }, text), error => error === failure);
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]!.byteLength <= 3 * sliceLength);
  assert.equal(encode.mock.callCount(), 1);
  assert.ok(encode.mock.calls[0]!.arguments[0]!.length <= sliceLength);
});

test("large text waits for backpressure before encoding or writing more", async context => {
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const failure = new Error("blocked sink rejected");
  let reject!: (reason: unknown) => void;
  let writes = 0;
  const writing = writeText({ write() {
    writes++;
    return new Promise<void>((_resolve, fail) => { reject = fail; });
  } }, "x".repeat(4 * sliceLength));
  await Promise.resolve();
  assert.equal(writes, 1);
  assert.equal(encode.mock.callCount(), 1);
  assert.ok(encode.mock.calls[0]!.arguments[0]!.length <= sliceLength);
  reject(failure);
  await assert.rejects(writing, error => error === failure);
  assert.equal(writes, 1);
  assert.equal(encode.mock.callCount(), 1);
});

for (const text of [
  "a".repeat(sliceLength - 1) + "😀é中".repeat(sliceLength),
  "中".repeat(sliceLength) + "é".repeat(sliceLength),
  "a".repeat(sliceLength - 1) + "\ud800x\udc00" + "b".repeat(sliceLength) + "\ud800",
]) {
  test(`large text preserves UTF-8 bytes across slice boundaries (${text.length} code units)`, async () => {
    const chunks: Uint8Array[] = [];
    await writeText({ async write(chunk) { chunks.push(chunk); } }, text);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every(chunk => chunk.byteLength <= 3 * sliceLength));
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(text));
    // Every chunk can be decoded independently, including a split surrogate pair.
    assert.equal(chunks.map(chunk => new TextDecoder("utf-8", { fatal: true }).decode(chunk)).join(""), Buffer.from(text).toString());
  });
}

test("empty and small text preserve individual sink write boundaries", async () => {
  const chunks: Uint8Array[] = [];
  const sink = { async write(chunk: Uint8Array) { chunks.push(chunk); } };
  for (const text of ["", "é😀", "a".repeat(sliceLength)]) await writeText(sink, text);
  assert.deepEqual(chunks.map(chunk => new TextDecoder().decode(chunk)), ["", "é😀", "a".repeat(sliceLength)]);
});

test("large text stops on output cancellation without encoding the remainder", async context => {
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  const controller = new AbortController();
  const reason = new Error("cancelled output");
  let writes = 0;
  const operation = createOutputOperation({ signal: controller.signal }, { async write() { writes++; controller.abort(reason); } });
  try {
    await assert.rejects(writeText(operation.output, "x".repeat(4 * sliceLength)), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(encode.mock.callCount(), 1);
  } finally { await operation.close(); }
});

test("large text preserves pipe admission limits", async () => {
  let admitted = 0;
  const failure = new Error("pipe byte cap");
  const pipe = createBytePipe({ highWaterMark: sliceLength, admitWrite(bytes) {
    if (admitted + bytes > sliceLength) throw failure;
    admitted += bytes;
  } });
  try {
    await assert.rejects(writeText(pipe.writable, "x".repeat(4 * sliceLength)), error => error === failure);
    assert.equal(admitted, sliceLength);
  } finally { await pipe.abort(); }
});
