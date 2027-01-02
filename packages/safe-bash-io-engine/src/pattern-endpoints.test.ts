import assert from "node:assert/strict";
import test from "node:test";
import { compilePatternBoundaries } from "./shell/pattern.js";

for (const pattern of ["*a", "@(a|*a)"]) {
  test(`boundary matching selects eligible endpoints for ${pattern}`, async () => {
    const search = await compilePatternBoundaries(pattern, {
      remaining: 100_000,
      signal: new AbortController().signal,
      exhausted() { assert.fail("unexpected work limit"); },
    }, false, true);
    for (const shortest of [false, true]) {
      assert.equal((await search("aba", shortest, false, end => end !== 1))[0], 3);
      assert.equal((await search("aba", shortest, false, end => end !== 3))[0], 1);
      assert.equal((await search("aba", shortest, false, () => false))[0], -1);
      assert.equal((await search("aba", shortest, true, end => end !== 3))[0], -1);
    }
  });
}

test("boundary matching skips surrogate interiors across multiple tokens", async () => {
  const search = await compilePatternBoundaries("?*a", {
    remaining: 1000, signal: new AbortController().signal,
    exhausted() { assert.fail("unexpected work limit"); },
  });
  assert.deepEqual([...await search("😀aa")], [4, -1, 4, -1, -1]);
  assert.deepEqual([...await search("😀aa", true)], [3, -1, 4, -1, -1]);
});
