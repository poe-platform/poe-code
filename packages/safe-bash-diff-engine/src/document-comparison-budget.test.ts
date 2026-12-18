import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

for (const length of [64, 16385]) for (const admitted of [false, true]) {
  test(`comparison admits payload blocks before reads: length=${length}, admitted=${admitted}`, async t => {
    const context = { command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} } };
    const allowed = admitted ? length : length === 64 ? 0 : 16384;
    const budget = new Budget(context, { maxWork: length + 1 + allowed });
    const otherBudget = new Budget(context, {});
    const left = new IndexedDocument(budget), right = new IndexedDocument(otherBudget);
    try {
      const text = "x".repeat(length);
      await left.load(toByteSource(text));
      await right.load(toByteSource(text));
      const leftRead = t.mock.method(left.data, "read"), rightRead = t.mock.method(right.data, "read");
      if (admitted) {
        assert.equal(await left.equal(0, right, 0), true);
        assert.equal(budget.remainingWork, 0);
      } else {
        await assert.rejects(left.equal(0, right, 0), /work limit exceeded/u);
      }
      const expected = admitted ? Math.ceil(length / 16384) : Math.floor(allowed / 16384);
      assert.equal(leftRead.mock.callCount(), expected);
      assert.equal(rightRead.mock.callCount(), expected);
      assert.deepEqual(leftRead.mock.calls.map(call => call.arguments),
        expected === 2 ? [[8, 16384], [16392, 1]] : expected === 1 ? [[8, Math.min(length, 16384)]] : []);
      if (length === 64) {
        // Reverse the comparison to use the unlimited budget and observe whether
        // the first attempt retained payloads in either document's cache.
        assert.equal(await right.equal(0, left, 0), true);
        assert.equal(leftRead.mock.callCount(), 1);
        assert.equal(rightRead.mock.callCount(), 1);
        assert.equal(await right.equal(0, left, 0), true);
        assert.equal(leftRead.mock.callCount(), 1);
        assert.equal(rightRead.mock.callCount(), 1);
      }
    } finally {
      await closeDocumentResources([left, right]);
      await closeDocumentResources([budget, otherBudget]);
    }
  });
}
