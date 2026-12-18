import assert from "node:assert/strict";
import test from "node:test";
import { convert } from "./html-to-markdown/helpers.js";

test("published html-to-markdown caps rendered bytes without charging discarded attributes", async () => {
  const result = await convert('<script src="123456789">ignored</script><p title="123456789">x</p>', {
    limits: { maxOutputBytes: 8 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\n");
  const overflow = await convert('<img src="/x" alt="[[[[[[">', { limits: { maxOutputBytes: 8 } });
  assert.equal(overflow.exitCode, 1);
  assert.equal(overflow.stdout, "");
  assert.match(overflow.stderr, /limit exceeded/u);
});
