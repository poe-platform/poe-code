import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncShuf } from "./index.js";

// GNU coreutils 9.7 skips input entirely when the requested head count is zero.
for (const count of [["-n0"], ["-n", "0"], ["--head-count=0"]]) {
  test(`synchronous shuf ${count.join(" ")} skips named input`, () => {
    const reads: string[] = [];
    assert.equal(evalSyncShuf(undefined, [...count, "/missing"], (path) => {
      reads.push(path);
      return undefined;
    }), "");
    assert.deepEqual(reads, []);
    assert.equal(evalSyncShuf(undefined, [...count, "/missing"]), "");
  });
}

test("synchronous shuf with a positive count reads named input", () => {
  const reads: string[] = [];
  assert.equal(evalSyncShuf(undefined, ["-n1", "/one"], (path) => {
    reads.push(path);
    return new TextEncoder().encode("one\n");
  }), "one\n");
  assert.deepEqual(reads, ["/one"]);
  assert.equal(evalSyncShuf(undefined, ["-n1", "/missing"], () => undefined), undefined);
});

test("synchronous shuf validates operands before skipping input", () => {
  assert.equal(evalSyncShuf(undefined, ["-n0", "/one", "/two"]), undefined);
});
