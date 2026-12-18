import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";

for (const name of ["gzip", "gunzip", "zcat"]) {
  test(`${name} accepts -H as the -h help alias`, () => {
    for (const [alias, help] of [["-H", "-h"], ["-ctH", "-cth"]] as const) {
      assert.deepEqual(parseOptions(name, [alias]), parseOptions(name, [help]));
    }
  });

  test(`${name} preserves -H as an operand after --`, () => {
    const options = parseOptions(name, ["--", "-H"]);
    assert.equal(options.help, false);
    assert.deepEqual(options.operands, ["-H"]);
  });
}

test("bzip2 does not accept the gzip -H alias", () => {
  for (const name of ["bzip2", "bunzip2", "bzcat"]) {
    assert.throws(() => parseOptions(name, ["-H"]), { message: "invalid option -- 'H'" });
  }
});
