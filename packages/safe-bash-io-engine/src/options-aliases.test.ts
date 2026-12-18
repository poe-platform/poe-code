import assert from "node:assert/strict";
import test from "node:test";
import { options } from "./internal.js";

// GNU getopt_long accepts a common prefix when all matches select the same option.
test("long abbreviations accept equivalent aliases and retain optional values", () => {
  const seen: unknown[] = [];
  const parsed = options(["--col=never", "--colo", "file"], "", { color: "color::", colour: "color::" },
    false, undefined, undefined, (key, value) => seen.push([key, value]));
  assert.deepEqual([...parsed.flags], ["color"]);
  assert.deepEqual([...parsed.values], [["color", ["never"]]]);
  assert.deepEqual(parsed.operands, ["file"]);
  assert.deepEqual(seen, [["color", "never"], ["color", undefined]]);
});

test("distinct options and different argument requirements remain ambiguous", () => {
  for (const aliases of [{ color: false, colour: false }, { color: "color:", colour: "color::" }, { color: "c", colour: "C" }] as const) {
    assert.throws(() => options(["--col"], "cC", aliases), /is ambiguous/);
  }
  assert.doesNotThrow(() => options(["--color=never"], "", { color: "color::", colour: "color:" }));
});
