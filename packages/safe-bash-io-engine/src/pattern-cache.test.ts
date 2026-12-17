import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesPattern, tryMatchesPatternSync } from "./shell/pattern.js";

function work() {
  return {
    signal: new AbortController().signal,
    remaining: 10000,
    exhausted(): never { throw new Error("budget exhausted"); },
  };
}

test("compiled and unsupported patterns share the 256-entry cache bound", async context => {
  // Node runs this file in its own process, giving the matcher a fresh cache.
  const observed: Map<string, RegExp | null>[] = [];
  const set = Map.prototype.set;
  const observer = context.mock.method(Map.prototype, "set", function(this: Map<string, RegExp | null>, key: string, value: RegExp | null) {
    if (key === "cache-?") observed.push(this);
    return set.call(this, key, value);
  });
  assert.equal(tryMatchesPatternSync("cache-?", "cache-x", work()), true);
  observer.mock.restore();
  const cache = observed[0];
  assert.ok(cache);
  assert.equal(cache.size, 1);
  const compiled = cache.get("cache-?");
  assert.ok(compiled instanceof RegExp);

  for (let batch = 0; batch < 3; batch++) {
    for (const prefix of ["?é", "[incomplete", "*a*b*c*d*e"]) {
      for (let index = 0; index < 300; index++) {
        const pattern = `${prefix}${batch}-${index}`;
        const freshWork = work();
        assert.equal(tryMatchesPatternSync(pattern, "x", freshWork), undefined);
        assert.equal(freshWork.remaining, 10000);
        assert.equal(cache.get(pattern), null);
        assert.ok(cache.size <= 256, `${pattern} retained ${cache.size} entries`);
      }
      assert.equal(cache.size, 256);
      const pattern = `${prefix}${batch}-299`;
      const keys: string[] = [...cache.keys()];
      const cachedWork = work();
      assert.equal(tryMatchesPatternSync(pattern, "x", cachedWork), undefined);
      assert.equal(cachedWork.remaining, 10000);
      assert.deepEqual([...cache.keys()], keys);
    }
    assert.equal(cache.has("cache-?"), false);
    assert.equal(tryMatchesPatternSync("cache-?", "cache-x", work()), true);
    assert.equal(tryMatchesPatternSync("cache-?", "cache-xy", work()), false);
    assert.ok(cache.get("cache-?") instanceof RegExp);
    assert.notEqual(cache.get("cache-?"), compiled);
    assert.equal(cache.size, 256);
  }

  // Cached rejections continue through the ordinary matcher unchanged.
  for (const [pattern, value] of [
    ["?é", "xé"],
    ["[incomplete", "[incomplete"],
    ["*a*b*c*d*e", "abcde"],
  ] as const) {
    assert.equal(tryMatchesPatternSync(pattern, value, work()), undefined);
    assert.equal(await matchesPattern(pattern, value, work()), true);
    assert.equal(await matchesPattern(pattern, "mismatch", work()), false);
    assert.equal(cache.size, 256);
  }

  const keys: string[] = [...cache.keys()];
  assert.equal(tryMatchesPatternSync("?".repeat(128), "x".repeat(128), work()), undefined);
  assert.deepEqual([...cache.keys()], keys);
});
