import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { filesystem, run } from "./helpers.test-support.js";

// Sparse matches are replayed sequentially after the hash table is complete.
// Keep that pass bounded without allocating an owned buffer for every match.
for (const outcome of ["success", "read", "cancel"] as const) {
  test(`bounded sparse match replay: ${outcome}`, async t => {
    const size = 2000;
    const old = Array.from({ length: size }, (_, i) => `line ${i}\n`).join("");
    const next = "new\n" + old.slice(old.indexOf("\n") + 1, old.lastIndexOf("line")) + "end\n";
    const fs = await filesystem({ old, next });
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error("replay cancelled");
    const allocate = PagedStorage.prototype.allocate, read = PagedStorage.prototype.read;
    const stores = new Map<PagedStorage, number>();
    const reads: number[] = [];
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
      const base = allocate.call(this, length);
      if (length === (size * 2 + 1) * 8 + size * 4) {
        stores.set(this, base + (size * 2 + 1) * 8);
      }
      return base;
    });
    t.mock.method(PagedStorage.prototype, "read", function (this: PagedStorage, position: number, length: number) {
      const matches = stores.get(this);
      if (matches !== undefined && position >= matches) {
        reads.push(length);
        if (outcome === "read") throw new Error("replay read failed");
        if (outcome === "cancel") controller.abort(reason);
      }
      return read.call(this, position, length);
    });
    const pending = run("diff", ["old", "next"], { fs, signal: controller.signal });
    if (outcome === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      if (outcome === "read") {
        assert.equal(result.exitCode, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /internal error/);
      } else {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "1c1\n< line 0\n---\n> new\n2000c2000\n< line 1999\n---\n> end\n");
        assert.equal(reads.reduce((sum, bytes) => sum + bytes, 0), size * 4);
      }
    }
    assert.ok(reads.length > 0 && reads.length < 10, `${reads.length} replay reads`);
    assert.ok(reads.every(bytes => bytes <= 4096), "bounded replay window");
  });
}
