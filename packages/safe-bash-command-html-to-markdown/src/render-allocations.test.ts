import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { convert } from "./fixtures.js";

for (const [name, source, expected] of [
  ["code fence", "<pre>" + "café 😀 sample\n".repeat(512) + "</pre>", "```\n" + "café 😀 sample\n".repeat(512) + "```\n"],
  ["blockquote", "<blockquote><p>" + "café 😀 sample ".repeat(512).trim() + "</p></blockquote>", "> " + "café 😀 sample ".repeat(512).trim() + "\n"],
]) {
  test(`${name} avoids a promise chain for every text character`, async () => {
    // Count allocations rather than wall time: stored text is processed in
    // bounded chunks even when a document contains one long text node.
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    hook.enable();
    let result;
    try { result = await convert(source!); }
    finally { hook.disable(); }
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.ok(promises < source!.length * 4, `allocated ${promises} promises for ${source!.length} characters`);
  });
}
