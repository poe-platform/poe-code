import assert from "node:assert/strict";
import test from "node:test";
import { cloneScalarVariables, createScalarVariables } from "../../src/shell/scalar-variables.js";

test("scalar snapshots preserve older children through parent edits and compaction", () => {
  const initial = Object.assign(Object.create(null), { removed: "original", kept: "original" });
  const parent = createScalarVariables(initial);
  const first = cloneScalarVariables(parent);
  delete parent.removed;
  parent.kept = "parent";
  for (let i = 0; i < 100; i++) parent[`added${i}`] = String(i);
  const second = cloneScalarVariables(parent);
  first.kept = "child";
  first.added0 = "child";
  delete second.kept;
  parent.removed = "restored";
  assert.deepEqual({ ...first }, { removed: "original", kept: "child", added0: "child" });
  assert.equal(parent.kept, "parent");
  assert.equal(parent.removed, "restored");
  assert.equal(parent.added0, "0");
  assert.equal(second.removed, undefined);
  assert.equal(Object.hasOwn(second, "removed"), false);
  assert.equal("kept" in second, false);
  assert.deepEqual(Object.keys(second).sort(), Array.from({ length: 100 }, (_, i) => `added${i}`).sort());
  assert.deepEqual({ ...cloneScalarVariables(second) }, { ...second });
});

test("forking and changing a few scalars never enumerate the shared dictionary", () => {
  let enumerations = 0;
  const initial = new Proxy(Object.assign(Object.create(null), { value: "original", unused: "untouched" }), {
    ownKeys(target) { enumerations++; return Reflect.ownKeys(target); },
  });
  const parent = createScalarVariables(initial);
  for (let i = 0; i < 100; i++) {
    parent.value = String(i);
    const child = cloneScalarVariables(parent);
    assert.equal(child.value, String(i));
    parent.value = "next";
    assert.equal(child.value, String(i));
    child.value = "child";
    delete child.unused;
    assert.equal(parent.value, "next");
    assert.equal(parent.unused, "untouched");
  }
  assert.equal(enumerations, 0);
});
