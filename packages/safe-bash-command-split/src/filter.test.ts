import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncSplit } from "./split.js";

test("sync split defers filters without writing files", () => {
  assert.equal(evalSyncSplit(new TextEncoder().encode("one\n"), ["--filter=cat"], undefined, () => {
    assert.fail("filter must not write a split file");
  }), undefined);
});
