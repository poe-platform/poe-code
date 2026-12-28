import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { lineBatches, Limits, SlicedLine, type Line, type ReadState } from "./shared.js";

function batches(input: string | ByteSource, reuse: boolean, maxRecords = 2) {
  const context: CommandContext = {
    command: "rg", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const state: ReadState = { bytesRead: 0, bytesSearched: 0, binaryOffset: null, skipped: false };
  return lineBatches(typeof input === "string" ? new TextEncoder().encode(input) : input, new Limits(context, {}), state, "binary", false, () => maxRecords, true, true, reuse);
}

function snapshot(line: Line) {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return [decode(line.bytes), decode(line.content), decode(line.rawBytes), line.rawLength, line.number, line.offset, line.terminated, line.all];
}

test("consumed multiline batches reuse lines and invalidate all byte views", async () => {
  const iterator = batches("a\r\nb\nc\0d\r\ne", true);
  const first = (await iterator.next()).value!;
  const lines = [...first];
  assert.deepEqual(first.map(snapshot), [
    ["a", "a\r", "a\r\n", 3, 1, 0, true, true],
    ["b", "b", "b\n", 2, 2, 3, true, true],
  ]);
  const second = (await iterator.next()).value!;
  assert.equal(second, first, "one batch array per iterator");
  assert.equal(second[0], lines[0], "reuse the consumed line object");
  assert.equal(second[1], lines[1]);
  assert.deepEqual(second.map(snapshot), [
    ["c", "c", "c\n", 2, 3, 5, true, true],
    ["d", "d\r", "d\r\n", 3, 4, 7, true, true],
  ]);
  assert.deepEqual((await iterator.next()).value!.map(snapshot), [["e", "e", "e", 1, 5, 10, false, true]]);
  assert.equal((await iterator.next()).done, true);
});

test("default batching keeps retained records and arrays intact", async () => {
  const iterator = batches("a\nb\nc\nd\n", false);
  const first = (await iterator.next()).value!;
  const saved = first.map(snapshot);
  const second = (await iterator.next()).value!;
  assert.notEqual(second, first);
  assert.notEqual(second[0], first[0]);
  assert.deepEqual(first.map(snapshot), saved);
  await iterator.return(undefined);
  assert.deepEqual(first.map(snapshot), saved);
});

test("reusable line pools belong to their iterator", async () => {
  const first = batches("a\nb\nc\nd\n", true);
  const second = batches("x\ny\nz\nw\n", true);
  const firstBatch = (await first.next()).value!;
  const saved = firstBatch.map(snapshot);
  const secondBatch = (await second.next()).value!;
  assert.notEqual(firstBatch, secondBatch);
  assert.notEqual(firstBatch[0], secondBatch[0]);
  await second.next();
  assert.deepEqual(firstBatch.map(snapshot), saved);
  await second.return(undefined);
  await first.return(undefined);
  const third = batches("own\ndata\n", true);
  const thirdBatch = (await third.next()).value!;
  assert.notEqual(thirdBatch[0], firstBatch[0]);
  assert.notEqual(thirdBatch[0], secondBatch[0]);
  assert.equal(new TextDecoder().decode(thirdBatch[0]!.content), "own");
  await third.return(undefined);
});

async function* chunks(...input: string[]) {
  for (const text of input) yield new TextEncoder().encode(text);
}

test("smaller batches release unused payloads while keeping reusable records", async () => {
  const iterator = batches(chunks("a\r\nb\0", "c\n", "d\ne\n"), true);
  const first = [...(await iterator.next()).value!];
  const [head, tail] = first;
  assert.ok(head instanceof SlicedLine && tail instanceof SlicedLine);
  assert.deepEqual(first.map(snapshot), [
    ["a", "a\r", "a\r\n", 3, 1, 0, true, true],
    ["b", "b", "b\n", 2, 2, 3, true, true],
  ]);
  const second = (await iterator.next()).value!;
  assert.ok(second[0] === head);
  assert.equal(new TextDecoder().decode(second[0]!.bytes), "c");
  assert.equal(tail.chunk.byteLength, 0, "the unused record must release its old input");
  for (const bytes of [tail.bytes, tail.content, tail.rawBytes]) assert.equal(bytes.byteLength, 0);
  const third = (await iterator.next()).value!;
  assert.ok(third[0] === head && third[1] === tail, "shrinking must not discard reusable records");
  assert.deepEqual(third.map((line: Line) => new TextDecoder().decode(line.bytes)), ["d", "e"]);
  await iterator.return(undefined);
});

test("cross-chunk records release the pooled payload they replace", async () => {
  const iterator = batches(chunks("a\nb\nc", "d\n", "e\nf\n"), true);
  const first = [...(await iterator.next()).value!];
  assert.deepEqual(first.map((line: Line) => new TextDecoder().decode(line.rawBytes)), ["a\n", "b\n"]);
  const second = (await iterator.next()).value!;
  assert.deepEqual(second.map(snapshot), [["cd", "cd", "cd\n", 3, 3, 4, true, true]]);
  for (const line of first) {
    assert.ok(line instanceof SlicedLine);
    assert.equal(line.chunk.byteLength, 0);
    for (const bytes of [line.bytes, line.content, line.rawBytes]) assert.equal(bytes.byteLength, 0);
  }
  const third = (await iterator.next()).value!;
  assert.ok(third[0] === first[0] && third[1] === first[1]);
  assert.deepEqual(third.map((line: Line) => new TextDecoder().decode(line.bytes)), ["e", "f"]);
  await iterator.return(undefined);
});

test("pooled batches can start with a cross-chunk record", async () => {
  const iterator = batches(chunks("a", "b\nc\n", "d\ne\n"), true);
  assert.deepEqual((await iterator.next()).value!.map((line: Line) => new TextDecoder().decode(line.bytes)), ["ab", "c"]);
  assert.deepEqual((await iterator.next()).value!.map((line: Line) => new TextDecoder().decode(line.bytes)), ["d", "e"]);
  assert.equal((await iterator.next()).done, true);
});

for (const reuse of [false, true]) {
  test(`tiny fragments do not repeatedly reset an idle pool: reuse=${reuse}`, async t => {
    let releases = 0;
    const reset = SlicedLine.prototype.reset;
    t.mock.method(SlicedLine.prototype, "reset", function (this: SlicedLine, ...args: Parameters<typeof reset>) {
      if (args[0].byteLength === 0) releases++;
      return reset.apply(this, args);
    });
    const iterator = batches(chunks("a\n".repeat(128), ...Array<string>(32).fill("b")), reuse, 128);
    assert.equal((await iterator.next()).value!.length, 128);
    assert.equal(new TextDecoder().decode((await iterator.next()).value![0]!.bytes), "b".repeat(32));
    assert.equal((await iterator.next()).done, true);
    assert.ok(releases <= (reuse ? 128 : 0), `${releases} resets for only 128 pooled records`);
  });
}
