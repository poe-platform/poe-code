import assert from "node:assert/strict";
import test from "node:test";
import { parseCsvRecords } from "../../src/commands/csvcut/index.js";

test("bundled csvcut charges record-source pulls before advancing an empty producer", async () => {
  let reads = 0;
  let retired = 0;
  const source = (): AsyncIterable<Uint8Array> => ({
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          return ++reads <= 32
            ? { done: false, value: new Uint8Array() }
            : { done: true, value: undefined };
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          retired++;
          return { done: true, value: undefined };
        }
      };
    }
  });
  await assert.rejects(parseCsvRecords(source, {
    signal: new AbortController().signal, limits: { work: 0 }
  }).next(), { code: "LIMIT" });
  assert.equal(reads, 0);
  assert.equal(retired, 1);
});
