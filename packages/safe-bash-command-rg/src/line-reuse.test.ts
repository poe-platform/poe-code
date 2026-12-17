import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { lineBatches, Limits, type Line, type ReadState } from "./shared.js";

function batches(input: string, reuse: boolean) {
  const context: CommandContext = {
    command: "rg", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const state: ReadState = { bytesRead: 0, bytesSearched: 0, binaryOffset: null, skipped: false };
  return lineBatches(new TextEncoder().encode(input), new Limits(context, {}), state, "binary", false, () => 2, true, true, reuse);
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
