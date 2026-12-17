import assert from "node:assert/strict";
import test from "node:test";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { options } from "safe-bash-io-engine/internal";
import { resolveSortLimits } from "./options.js";

// GNU sort documents bare sizes in KiB and b/K/M/G/T/P/E/Z/Y suffixes.
for (const [size, bytes] of [
  ["2048", 2 ** 21], ["2048K", 2 ** 21], ["2048k", 2 ** 21],
  ["2M", 2 ** 21], ["2m", 2 ** 21], ["2097152b", 2 ** 21],
  ["1G", 2 ** 30], ["1T", 2 ** 40], ["1P", 2 ** 50],
  ["0Y", 2 ** 20], ["0Z", 2 ** 20], ["0E", 2 ** 20], ["0R", 2 ** 20], ["0Q", 2 ** 20],
  ["0", 2 ** 20], ["1b", 2 ** 20], ["1K", 2 ** 20],
  ["50%", defaultStorageCacheBytes], ["12.5%", defaultStorageCacheBytes / 4],
] as const) {
  test(`sort buffer size ${size}`, () => {
    assert.equal(resolveSortLimits({}, options(["-S", size], "S:")).memoryBytes, bytes);
  });
}

test("percentages use the caller budget and preserve sandbox bounds", () => {
  assert.equal(resolveSortLimits({ memoryBytes: 8 * 2 ** 20 }, options(["-S", "50%"], "S:")).memoryBytes, 4 * 2 ** 20);
  for (const size of ["", "-1", "1KB", "1.5M", "NaN%", "Infinity%", "1e2%", "1E", "1Z", "1Y"]) {
    assert.throws(() => resolveSortLimits({}, options(["-S", size], "S:")));
  }
  assert.throws(() => resolveSortLimits({ memoryBytes: 1 }));
  assert.throws(() => resolveSortLimits({}, options(["--batch-size=33"], "", { "batch-size": "batch-size" })));
});
