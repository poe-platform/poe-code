import assert from "node:assert/strict";
import test from "node:test";
import { options, UsageError } from "./internal.js";

for (const character of ["?", "é", "😀", "𐐀"]) {
  for (const prefix of ["", "ab"]) {
    test(`short-option errors preserve ${character} after '${prefix}'`, () => {
      const seen: string[] = [];
      assert.throws(
        () => options([`-${prefix}${character}z`], "ab", {}, false, undefined, undefined,
          key => seen.push(key)),
        new UsageError(`invalid option -- '${character}'`),
      );
      assert.deepEqual(seen, [...prefix]);
    });
  }

  test(`short-option values and operands preserve ${character} and callback offsets`, () => {
    const seen: unknown[] = [];
    const parsed = options([`-abo${character}tail`, "-o", character, "--", `-${character}`], "abo:", {},
      false, index => seen.push(index), (key, index, offset) => seen.push([key, index, offset]));
    assert.deepEqual([...parsed.flags], ["a", "b", "o"]);
    assert.deepEqual(parsed.values.get("o"), [`${character}tail`, character]);
    assert.deepEqual(parsed.operands, [`-${character}`]);
    assert.deepEqual(seen, [["o", 0, 4], ["o", 2, 0], 4]);
    assert.deepEqual(options(["file", `-${character}`], "", {}, true).operands, ["file", `-${character}`]);
  });
}
