import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { evalSyncCompression } from "./sync.js";

for (const args of [["--license"], ["-L"], ["--license", "--bad"], ["-LQ"], ["input", "-ctLQ"]]) {
  test(`gzip ${args.join(" ")} stops at license information`, () => {
    const options = parseOptions("gzip", args);
    assert.equal(options.gzipLicense, true);
    assert.equal(options.help, false);
    assert.deepEqual(options.operands, args[0] === "input" ? ["input"] : []);
  });
}

test("synchronous gzip defers license output to the command", () => {
  for (const flag of ["--license", "-L"]) {
    assert.equal(evalSyncCompression("gzip", new Uint8Array(), ["-c", flag]), undefined);
  }
});

for (const [args, message] of [
  [["--bad", "--license"], "unrecognized option '--bad'"],
  [["-QL"], "invalid option -- 'Q'"],
] as const) {
  test(`gzip ${args.join(" ")} preserves earlier errors`, () => {
    assert.throws(() => parseOptions("gzip", args), { message });
  });
}

for (const name of ["gzip", "gunzip", "zcat"]) {
  test(`${name} distinguishes license options from filenames and other information`, () => {
    for (const flag of ["--license", "-L"]) assert.equal(parseOptions(name, [flag]).gzipLicense, true);
    const files = parseOptions(name, ["--", "--license", "-L"]);
    assert.deepEqual(files.operands, ["--license", "-L"]);
    assert.equal(files.gzipLicense, undefined);
    assert.equal(parseOptions(name, ["--help"]).help, true);
    // Version support is independent of license support.
    assert.throws(() => parseOptions(name, ["--version"]), { message: "unrecognized option '--version'" });
    assert.throws(() => parseOptions(name, ["-V"]), { message: "invalid option -- 'V'" });
  });
}
