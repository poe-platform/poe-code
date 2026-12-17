import assert from "node:assert/strict";
import test from "node:test";
import { options } from "./internal.js";

test("optional long values support abbreviations without consuming operands or option values", () => {
  const seen: unknown[] = [];
  const parsed = options(
    ["--chec=quiet", "--check", "file", "-o", "--check=silent", "--check=", "--", "--check=quiet"],
    "co:", { check: "check::", output: "o" }, false,
    index => seen.push(["operand", index]),
    (key, index, offset) => seen.push(["value", key, index, offset]),
    (key, value) => seen.push(["option", key, value]),
  );
  assert.deepEqual([...parsed.flags], ["check", "o"]);
  assert.deepEqual([...parsed.values], [["check", ["quiet", ""]], ["o", ["--check=silent"]]]);
  assert.deepEqual(parsed.operands, ["file", "--check=quiet"]);
  assert.deepEqual(seen, [
    ["value", "check", 0, 7], ["option", "check", "quiet"],
    ["option", "check", undefined], ["operand", 2],
    ["value", "o", 4, 0], ["option", "o", "--check=silent"],
    ["value", "check", 5, 8], ["option", "check", ""], ["operand", 7],
  ]);
});

test("required long values still consume their following argument", () => {
  const parsed = options(["--output", "--check=quiet", "-c"], "co:", { check: "check::", output: "o" });
  assert.deepEqual([...parsed.values], [["o", ["--check=quiet"]]]);
  assert.deepEqual([...parsed.flags], ["o", "c"]);
});
