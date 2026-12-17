import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncTee } from "./internal.js";

const input = new TextEncoder().encode("A");

for (const append of [false, true]) {
  test(`tee declines multiple targets before writing (append=${append})`, () => {
    const files = new Map([["first", "Q"], ["second", "R"]]);
    const writes: string[] = [];
    const result = evalSyncTee(input, [...(append ? ["-a"] : []), "first", "second"], (path, bytes, append) => {
      writes.push(path);
      if (path === "second") return false;
      files.set(path, (append ? files.get(path)! : "") + new TextDecoder().decode(bytes));
      return true;
    });
    assert.equal(result, undefined);
    assert.deepEqual(writes, []);
    assert.deepEqual([...files], [["first", "Q"], ["second", "R"]]);
  });

  test(`tee retains single-target output (append=${append})`, () => {
    let contents = "Q";
    const result = evalSyncTee(input, [...(append ? ["-a"] : []), "first"], (path, bytes, shouldAppend) => {
      assert.equal(path, "first");
      assert.equal(shouldAppend, append);
      contents = (shouldAppend ? contents : "") + new TextDecoder().decode(bytes);
      return true;
    });
    assert.equal(result, "A");
    assert.equal(contents, append ? "QA" : "A");
  });
}

test("tee declines duplicate targets before writing", () => {
  assert.equal(evalSyncTee(input, ["-a", "first", "first"], () => {
    assert.fail("duplicate operands must not begin a non-transactional write");
  }), undefined);
});

test("tee declines an unavailable single-target write", () => {
  assert.equal(evalSyncTee(input, ["first"], () => false), undefined);
  assert.equal(evalSyncTee(input, ["first"]), undefined);
});
