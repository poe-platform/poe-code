import assert from "node:assert/strict";
import test from "node:test";
import { rows } from "./shared.js";

for (const width of [0, -1, 0.5, 1.5, NaN, Infinity, -Infinity]) {
  test(`rows rejects width ${width} before reading input`, async () => {
    let reads = 0;
    const source = (async function* () {
      reads++;
      yield Uint8Array.of(1, 2, 3);
    })();
    const iterator = rows(source, width)[Symbol.asyncIterator]();
    try {
      await assert.rejects(iterator.next(), {
        name: "RangeError",
        message: "row width must be a positive integer",
      });
      assert.equal(reads, 0);
    } finally {
      await iterator.return?.();
    }
  });
}

for (const width of [1, 2, 3, 8]) {
  test(`rows preserves bytes across empty and partial chunks at width ${width}`, async () => {
    const source = (async function* () {
      for (const chunk of [[], [1], [], [2, 3, 4, 5], [], [6, 7], []]) {
        yield Uint8Array.from(chunk);
      }
    })();
    const actual = [];
    for await (const row of rows(source, width)) actual.push([...row]);
    const expected = [];
    const bytes = [1, 2, 3, 4, 5, 6, 7];
    for (let offset = 0; offset < bytes.length; offset += width) {
      expected.push(bytes.slice(offset, offset + width));
    }
    assert.deepEqual(actual, expected);
  });
}
