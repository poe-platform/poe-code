import assert from "node:assert/strict";
import test from "node:test";
import {decodeString, fieldWidths, fixedFields} from "./float.js";

test("fixed field iterators survive Wasm memory growth between fields", () => {
  const widths = fieldWidths("1:2 3 *");
  assert.deepEqual(widths.next().value, [1, 2]);
  const fields = fixedFields([1, 2, 0, 3, 0, 4294967295], 9);
  assert.deepEqual(fields.next().value, [1, 3]);
  assert.equal(decodeString("x".repeat(1_000_000) + "\\n").length, 1_000_001);
  assert.deepEqual([...widths], [[0, 3], [0, 4294967295]]);
  assert.deepEqual([...fields], [[3, 6], [6, 9]]);
});

test("fixed field ranges clip large unsigned widths without wrapping", () => {
  assert.deepEqual([...fixedFields([4294967295, 4294967295], 4)], [[4, 4]]);
  assert.deepEqual([...fixedFields([1, 4294967295], 4294967295)], [[1, 4294967295]]);
  assert.deepEqual([...fixedFields([0, 2, 0, 3], 0)], []);
});
