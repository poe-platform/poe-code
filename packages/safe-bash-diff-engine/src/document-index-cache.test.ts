import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

for (const width of [255, 256, 257, 512, 513, 2048]) {
  test(`backward comparison scans reuse bounded line-index blocks at width ${width}`, async t => {
    const controller = new AbortController();
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxWork: 1_000_000 });
    const left = new IndexedDocument(budget), right = new IndexedDocument(budget);
    try {
      await left.load(toByteSource("left\n".repeat(4)));
      await right.load(toByteSource("right\n".repeat(width)));
      let reads = 0, largestRead = 0;
      const read = PagedStorage.prototype.read;
      t.mock.method(PagedStorage.prototype, "read", function (this: PagedStorage, position: number, length: number) {
        assert.notEqual(this, left.data, "different hashes need no payload reads");
        assert.notEqual(this, right.data, "different hashes need no payload reads");
        reads++;
        largestRead = Math.max(largestRead, length);
        return read.call(this, position, length);
      });
      const before = budget.remainingWork;
      for (let row = 3; row >= 0; row--) {
        for (let column = width - 1; column >= 0; column--) {
          assert.equal(await left.equal(row, right, column), false);
        }
      }
      assert.equal(before - budget.remainingWork, 4 * width, "cache hits still charge every comparison");
      const blocks = Math.ceil(width / 256);
      assert.equal(reads, 1 + blocks * (width <= 512 ? 1 : 4), "only two metadata blocks remain cached per document");
      assert.ok(largestRead <= 257 * 12, "each read includes at most one bounded block and its preceding end");
      const reason = new Error("cancel cached metadata comparison");
      controller.abort(reason);
      await assert.rejects(left.equal(0, right, 0), error => error === reason);
    } finally { await closeDocumentResources([left, right, budget]); }
  });
}
