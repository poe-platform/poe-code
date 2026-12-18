import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

// GNU gzip exits as soon as getopt reaches help, in argument and flag order.
for (const args of [
  ["--help", "--bad"], ["--help", "-Q"], ["-h", "--bad"], ["-hQ"],
  ["-HQ"], ["input", "-cthQ"], ["--help", "--suffix"],
  ["--help", "--", "--bad"],
]) {
  test(`gzip ${args.join(" ")} stops at help`, () => {
    const options = parseOptions("gzip", args);
    assert.equal(options.help, true);
    assert.deepEqual(options.operands, args[0] === "input" ? ["input"] : []);
  });
}

for (const [args, message] of [
  [["--bad", "--help"], "unrecognized option '--bad'"],
  [["--bad", "-h"], "unrecognized option '--bad'"],
  [["-Q", "--help"], "invalid option -- 'Q'"],
  [["-Qh"], "invalid option -- 'Q'"],
  [["-QH"], "invalid option -- 'Q'"],
] as const) {
  test(`gzip ${args.join(" ")} retains errors before help`, () => {
    assert.throws(() => parseOptions("gzip", args), { message });
  });
}

test("gzip treats help after -- or as a suffix value as data", () => {
  const options = parseOptions("gzip", ["--", "--help", "-hQ", "-HQ"]);
  assert.equal(options.help, false);
  assert.deepEqual(options.operands, ["--help", "-hQ", "-HQ"]);
  for (const args of [["--suffix", "--help"], ["-S", "-h"], ["-Sh"]]) {
    const options = parseOptions("gzip", args);
    assert.equal(options.help, false);
    assert.equal(options.suffix, args.length === 2 ? args[1] : "h");
  }
});
