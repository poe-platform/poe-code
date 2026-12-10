import assert from "node:assert/strict";
import test from "node:test";
import type { FuseStat, FuseFileSystem } from "@poe-code/safe-fs/runtime-core";

type Same<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends
  (<Value>() => Value extends Expected ? 1 : 2) ? true : false;

const minimal: FuseStat = { type: "file", size: 19n };

test("allocatedBytes is an optional readonly bigint on FuseStat", () => {
  const shape: Same<Pick<FuseStat, "allocatedBytes">, Readonly<{ allocatedBytes?: bigint }>> = true;
  const statResult: Same<Awaited<ReturnType<FuseFileSystem["getattr"]>>, FuseStat> = true;
  const lookupResult: Same<Awaited<ReturnType<FuseFileSystem["lookup"]>>["attr"], FuseStat> = true;
  assert.equal(shape, true);
  assert.equal(statResult, true);
  assert.equal(lookupResult, true);
});

test("native metadata can omit unknown allocation", () => {
  assert.equal(minimal.allocatedBytes, undefined);
  assert.equal(Object.hasOwn(minimal, "allocatedBytes"), false);
  assert.equal(minimal.size, 19n);
});

test("known zero and exact allocation are distinct from absent unknown metadata", () => {
  for (const allocatedBytes of [0n, 512n, 9007199254740993n]) {
    const stat: FuseStat = { ...minimal, allocatedBytes };
    assert.equal(Object.hasOwn(stat, "allocatedBytes"), true);
    assert.equal(stat.allocatedBytes, allocatedBytes);
    assert.equal(stat.size, minimal.size);
  }
});
