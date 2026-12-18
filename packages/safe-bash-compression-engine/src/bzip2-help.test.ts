import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

// bzip2 1.0.8 exits from usage() in the short pass or the following long pass.
for (const args of [
  ["--help", "--bad"], ["-h", "--bad"], ["-hQ"], ["--bad", "-h"],
  ["-h", "-Q"], ["--help", "--", "-Q"], ["-h", "--", "--bad"],
  ["-cth", "input"],
]) {
  test(`bzip2 ${args.join(" ")} stops when help is reached`, () => {
    assert.equal(parseOptions("bzip2", args).help, true);
  });
}

for (const [args, message] of [
  [["--bad", "--help"], "unrecognized option '--bad'"],
  [["--help", "-Q"], "invalid option -- 'Q'"],
  [["-Qh"], "invalid option -- 'Q'"],
  [["-Q", "-h"], "invalid option -- 'Q'"],
] as const) {
  test(`bzip2 ${args.join(" ")} retains errors before help`, () => {
    assert.throws(() => parseOptions("bzip2", args), { message });
  });
}

test("bzip2 treats help after the terminator as an operand in both passes", () => {
  const result = parseOptions("bzip2", ["--", "--help", "-hQ"]);
  assert.equal(result.help, false);
  assert.deepEqual(result.operands, ["--help", "-hQ"]);
});
