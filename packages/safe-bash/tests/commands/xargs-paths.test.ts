import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncXargs } from "../../src/commands/execution.js";

test("xargs preserves internal separators and strips trailing slashes for path commands", () => {
  const paths = new TextEncoder().encode("/// a//b" + "/".repeat(8192) + "c.txt/// plain");
  assert.equal(evalSyncXargs(paths, ["basename", "-s", ".txt"]), "/\nc\nplain\n");
  assert.equal(evalSyncXargs(paths, ["dirname"]), "/\na//b\n.\n");
});
