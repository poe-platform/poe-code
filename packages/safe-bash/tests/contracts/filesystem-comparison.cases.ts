import assert from "node:assert/strict";
import test from "node:test";
import type { FsOptions } from "../../src/contracts/index.js";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

type Same<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends
  (<Value>() => Value extends Expected ? 1 : 2) ? true : false;

test("inode comparison has an optional async three-valued signature", () => {
  const exact: Same<NonNullable<FuseFileSystem["sameInode"]>,
    (ino: FuseInode, other: FuseInode, options?: FsOptions) => Promise<boolean | undefined>> = true;
  const absent: Pick<FuseFileSystem, "sameInode"> = {};
  assert.equal(exact, true);
  assert.equal(absent.sameInode, undefined);
});

test("comparison forwarding retains inode references and signal without serialization", async () => {
  const controller = new AbortController();
  const filesystem = createMemoryFuseFileSystem();
  const peer = createMemoryFuseFileSystem();
  const calls: unknown[][] = [];
  const compare: NonNullable<FuseFileSystem["sameInode"]> = async (...args) => {
    calls.push(args);
    args[2]?.signal?.throwIfAborted();
    return undefined;
  };
  try {
    assert.equal(await compare(filesystem.root, peer.root, { signal: controller.signal }), undefined);
    assert.equal(calls[0]![0], filesystem.root);
    assert.equal(calls[0]![1], peer.root);
    assert.equal((calls[0]![2] as FsOptions).signal, controller.signal);
    const reason = new Error("cancel comparison");
    controller.abort(reason);
    await assert.rejects(compare(filesystem.root, peer.root, { signal: controller.signal }), error => error === reason);
  } finally {
    await Promise.all([filesystem.destroy(), peer.destroy()]);
  }
});
