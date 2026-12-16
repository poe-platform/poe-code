import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

for (const [columns, flags, output] of [
  ["1-", [], "x,y\na,a\n"],
  ["1:2", [], "x,y\na,a\n"],
  ["1-2", [], "x,y\na,a\n"],
  ["2-1", [], "x,y\na,a\na,b\nb,a\n"],
  ["-1", ["--zero"], "x,y\na,a\nb,a\n"],
  ["1-", ["-l"], "line_numbers,x,y\n1,a,a\n"],
] as const) test(`sync csvgrep column range ${columns} ${flags.join(" ")}`, () => {
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode("x,y\na,a\na,b\nb,a\n"),
    ["-c", columns, "-m", "a", ...flags]), output);
});

test("sync csvgrep invalid range returns to the command error path", () => {
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode("x,y\na,a\n"),
    ["-c", "1:3", "-m", "a"]), undefined);
});
