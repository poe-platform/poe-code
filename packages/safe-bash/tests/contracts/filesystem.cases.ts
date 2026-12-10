import assert from "node:assert/strict";
import test from "node:test";
import type { FsOptions } from "../../src/contracts/index.js";
import type { FuseFileSystem, FuseInode, FuseRemovalReceipt, FuseRemoveOptions, FuseStat } from "@poe-code/safe-fs/runtime-core";

type Same<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends
  (<Value>() => Value extends Expected ? 1 : 2) ? true : false;

test("rmdir is an optional retained-parent operation with signal options", () => {
  const absent: Pick<FuseFileSystem, "rmdir"> = {};
  const signature: Same<FuseFileSystem["rmdir"],
    ((parent: FuseInode, name: Uint8Array, options?: FuseRemoveOptions) => Promise<FuseRemovalReceipt | void>) | undefined> = true;
  const signalOnly: Same<Pick<FsOptions, "signal">, Readonly<{ signal?: AbortSignal }>> = true;
  const optional: FsOptions = {};
  assert.equal(absent.rmdir, undefined);
  assert.equal(signature, true);
  assert.equal(signalOnly, true);
  assert.equal(optional.signal, undefined);
});

test("directory removal does not require an unlink implementation", () => {
  const signature: Same<FuseFileSystem["unlink"],
    ((parent: FuseInode, name: Uint8Array, options?: FuseRemoveOptions) => Promise<FuseRemovalReceipt | void>) | undefined> = true;
  const filesystem: Pick<FuseFileSystem, "unlink" | "rmdir"> = {};
  assert.equal(signature, true);
  assert.equal(filesystem.unlink, undefined);
  assert.equal(filesystem.rmdir, undefined);
});

test("snapshot rmdir is optional readonly directory metadata", () => {
  const shape: Same<Pick<FuseStat, "snapshotRmdir">, Readonly<{ snapshotRmdir?: boolean }>> = true;
  const omitted: FuseStat = { type: "directory", size: 0n };
  const strict: FuseStat = { ...omitted, snapshotRmdir: false };
  const snapshot: FuseStat = { ...omitted, snapshotRmdir: true };
  assert.equal(shape, true);
  assert.equal(omitted.snapshotRmdir, undefined);
  assert.equal(strict.snapshotRmdir, false);
  assert.equal(snapshot.snapshotRmdir, true);
});

test("removal disclosures do not imply an optional rmdir implementation", () => {
  const stat: FuseStat = { type: "directory", size: 0n, snapshotRmdir: true, conditionalRemoval: false };
  const filesystem: Pick<FuseFileSystem, "rmdir"> = {};
  assert.equal(filesystem.rmdir, undefined);
  assert.equal(stat.snapshotRmdir, true);
  assert.equal(stat.conditionalRemoval, false);
});
