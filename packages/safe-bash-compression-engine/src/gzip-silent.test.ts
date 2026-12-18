import assert from "node:assert/strict";
import test from "node:test";
import { createOptionsParser, formats, parseOptions } from "./options.js";

for (const command of ["gzip", "gunzip", "zcat"]) {
  test(`${command} treats --silent exactly like --quiet`, () => {
    for (const args of [
      ["--silent"], ["--silent", "--silent"], ["--quiet", "--silent"],
      ["--verbose", "--silent"], ["--silent", "--verbose"],
    ]) {
      assert.deepEqual(
        parseOptions(command, args),
        parseOptions(command, args.map(arg => arg === "--silent" ? "--quiet" : arg)),
      );
    }
    assert.equal(parseOptions(command, ["--silent", "--silent"]).quiet, 1);
  });

  test(`${command} keeps --silent after -- as a filename`, () => {
    const options = parseOptions(command, ["--", "--silent"]);
    assert.equal(options.quiet, 0);
    assert.deepEqual(options.operands, ["--silent"]);
    assert.throws(() => parseOptions(command, ["--silent=yes"]));
  });
}

test("gzip's --silent alias does not change other compression formats", () => {
  for (const command of ["bzip2", "zstd"]) {
    assert.throws(() => parseOptions(command, ["--silent"]));
  }
  const parseXz = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz"] }]);
  assert.throws(() => parseXz("xz", ["--silent"]));
});
