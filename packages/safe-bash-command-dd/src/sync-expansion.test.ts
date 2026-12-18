import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "./sync.js";
import { run } from "./helpers.js";

const encoder = new TextEncoder();

for (const [name, input, conversion, cbs] of [
  ["block newline padding", "\n".repeat(5), "block", 4096],
  ["block next record", "\n".repeat(4) + "x", "block", 4096],
  ["block final padding", "\n".repeat(5) + "x", "block", 3000],
  ["unblock single-byte records", "x".repeat(8193), "unblock", 1],
  ["unblock record newline", "xx".repeat(5461) + "x x", "unblock", 2],
  ["unblock retained spaces", (" ".repeat(4095) + "x").repeat(4), "unblock", 4096],
  ["unblock final newline", "x".repeat(16375), "unblock", 1638],
] as const) {
  test(`sync dd bounds ${name} before growing output or writing files`, () => {
    const bytes = encoder.encode(input);
    for (const output of [[], ["of=/output"], ["of=/dev/null"]]) {
      let largestArray = 0;
      let writes = 0;
      let result: string | undefined;
      const push = Array.prototype.push;
      const args = [`conv=${conversion}`, `cbs=${cbs}`, "status=none", ...output];
      Array.prototype.push = function (...items) {
        largestArray = Math.max(largestArray, this.length + items.length);
        return push.apply(this, items);
      };
      try {
        result = evalSyncDd(bytes, args, undefined, () => { writes++; return true; });
      } finally {
        Array.prototype.push = push;
      }
      assert.ok(largestArray <= 16384, `output grew to ${largestArray} entries`);
      assert.equal(writes, 0);
      assert.equal(result, undefined);
    }
  });
}

for (const [input, conversion, cbs, expected] of [
  ["\n".repeat(4), "block", 4096, " ".repeat(16384)],
  ["\n".repeat(3) + "x", "block", 4096, " ".repeat(12288) + "x" + " ".repeat(4095)],
  ["x".repeat(8192), "unblock", 1, "x\n".repeat(8192)],
  [" x  ", "unblock", 4, " x\n"],
  ["x".repeat(4097), "block", 4096, "x".repeat(4096)],
] as const) {
  test(`sync dd preserves admitted ${conversion} records with cbs=${cbs} and ${input.length} input bytes`, () => {
    assert.equal(evalSyncDd(encoder.encode(input), [`conv=${conversion}`, `cbs=${cbs}`, "status=none"]), expected);
  });
}

for (const [input, conversion, cbs, expected] of [
  ["\n".repeat(5), "block", 4096, " ".repeat(20480)],
  ["x".repeat(8193), "unblock", 1, "x\n".repeat(8193)],
] as const) {
  test(`streaming dd preserves expanded ${conversion} output after sync declines`, async () => {
    const args = [`conv=${conversion}`, `cbs=${cbs}`, "status=none"];
    const bytes = encoder.encode(input);
    assert.equal(evalSyncDd(bytes, args), undefined);
    const result = await run(args, bytes);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, encoder.encode(expected));
  });
}
