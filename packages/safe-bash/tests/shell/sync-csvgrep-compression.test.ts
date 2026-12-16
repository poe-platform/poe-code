import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("sync csvgrep delegates named compressed files to the streaming decoder", () => {
  const plain = new TextEncoder().encode("name\nAda\n");
  for (const suffix of ["gz", "bz2", "xz", "zst"]) {
    assert.equal(evalSyncCsvgrep(undefined, ["-cname", "-mAda", `data.${suffix}`], () => plain), undefined);
  }
  assert.equal(evalSyncCsvgrep(undefined, ["-cname", "-mAda", "data.csv"], () => plain), "name\nAda\n");
});
