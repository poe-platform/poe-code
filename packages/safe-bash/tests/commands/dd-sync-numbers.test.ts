import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled sync dd accepts the maximum count and declines numeric overflow before writing", () => {
  const input = new TextEncoder().encode("a");
  assert.equal(evalSyncDd(input, ["count=9223372036854775807", "status=none"]), "a");
  let writes = 0;
  assert.equal(evalSyncDd(input, ["count=9223372036854775808", "status=none", "of=/output"],
    undefined, () => { writes++; return true; }), undefined);
  assert.equal(writes, 0);
});
