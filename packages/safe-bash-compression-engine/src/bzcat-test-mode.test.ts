import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

for (const flag of ["-t", "--test"]) {
  test(`bzcat ${flag} retains implicit stdout for named files`, () => {
    for (const operands of [["a.bz2"], ["-", "a.bz2"], ["a.bz2", "-"]]) {
      const parsed = parseOptions("bzcat", [flag, ...operands]);
      assert.equal(parsed.test, true);
      assert.equal(parsed.stdout, true);
      assert.deepEqual(parsed.operands, operands);
    }
  });

  test(`bzcat ${flag} allows stdin testing without explicit stdout`, () => {
    for (const operands of [[], ["-"]]) {
      assert.equal(parseOptions("bzcat", [flag, ...operands]).stdout, false);
      assert.equal(parseOptions("bzcat", [flag, "-c", ...operands]).stdout, true);
    }
  });
}
