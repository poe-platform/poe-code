import { constants } from "node:os";
import { getSystemErrorMap } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FsError, isErrnoCode } from "../src/contracts/errors.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { compareFuseInodes } from "../src/fs/fuse-identity.js";
import { resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";

const cores: FuseFileSystem[] = [];
afterEach(async () => {
  for (const fs of cores.splice(0).reverse()) await fs.destroy();
});

describe("Node provider policy", () => {
  it("retains every supported native errno and ENOTSUP alias", () => {
    for (const [errno, [code]] of getSystemErrorMap()) {
      if (isErrnoCode(code) && code !== "EOPNOTSUPP") expect(new FsError(code).errno).toBe(errno);
    }
    expect(new FsError("ESTALE").errno).toBe(-Math.abs(constants.errno.ESTALE!));
    expect(new FsError("EOPNOTSUPP").errno).toBe(new FsError("ENOTSUP").errno);
  });

  it.each(["owned", "opaque"] as const)("compares retained S3 inodes through a read-only view with %s storage proofs", async mode => {
    const transport = new MockS3Client({ buckets: ["test"] });
    if (mode === "opaque") {
      const head = transport.headObject.bind(transport);
      // Serialization preserves public metadata without carrying private ownership proof.
      vi.spyOn(transport, "headObject").mockImplementation(async (...args) => structuredClone(await head(...args)));
    }
    const s3 = createS3FuseFileSystem({ bucket: "test", transport });
    const memory = createMemoryFuseFileSystem();
    const view = createReadOnlyFuseFileSystem(s3);
    cores.push(s3, memory, view);
    await writeFuseFile(s3, "/file", Uint8Array.of(1));
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    const original = await resolveFusePath(s3, "/file");
    const alias = await resolveFusePath(view, "/file");
    const other = await resolveFusePath(memory, "/file");
    expect(await compareFuseInodes(s3, original.ino, view, alias.ino, {})).toBe(true);
    expect(await compareFuseInodes(s3, original.ino, memory, other.ino, {})).toBe(mode === "owned" ? false : undefined);
    await expect(compareFuseInodes(memory, original.ino, view, alias.ino, {})).rejects.toMatchObject({ code: "EBADF" });
    await expect(compareFuseInodes(s3, { ...original.ino }, view, alias.ino, {})).rejects.toMatchObject({ code: "EBADF" });
    await alias.forget();
    await original.forget();
    await expect(compareFuseInodes(s3, original.ino, memory, other.ino, {})).rejects.toMatchObject({ code: "EBADF" });
    await other.forget();
  });

  it.each(["clone", "replay", "Bucket", "Key"] as const)("keeps S3 identity independent of a %s HEAD response or request", async mode => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const left = createS3FuseFileSystem({ bucket: "test", transport });
    const right = createS3FuseFileSystem({ bucket: "test", transport });
    cores.push(left, right);
    for (const path of ["/first", "/second"]) await writeFuseFile(left, path, Uint8Array.of(1));
    const input = { Bucket: "test", Key: "first" };
    const head = transport.headObject.bind(transport);
    const shared = await head(input);
    const observed = vi.spyOn(transport, "headObject").mockImplementation(async (query, options) => {
      if (mode === "clone") return { ...await head(query, options) };
      if (mode === "Bucket" || mode === "Key") Object.assign(query, { [mode]: "changed" });
      return shared;
    });
    const [first, independent, second] = await Promise.all([
      resolveFusePath(left, "/first"), resolveFusePath(right, "/first"), resolveFusePath(left, "/second"),
    ]);
    expect(observed).toHaveBeenCalled();
    expect(await compareFuseInodes(left, first.ino, right, independent.ino, {})).toBeUndefined();
    expect(await compareFuseInodes(left, first.ino, left, second.ino, {})).toBe(false);
    expect(await compareFuseInodes(left, first.ino, left, first.ino, {})).toBe(true);
    await Promise.all([first.forget(), independent.forget(), second.forget()]);
  });

  it("keeps a paused provider comparison independent of another call and its cancellation", async () => {
    const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
    cores.push(left, right);
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pause = new Promise<void>(resolve => { resume = resolve; });
    const compare = left.sameInode!.bind(left);
    const pendingCall = vi.spyOn(left, "sameInode").mockImplementation(async (ino, other) => {
      entered();
      await pause;
      return compare(ino, other);
    });
    const controller = new AbortController();
    const pending = compareFuseInodes(left, left.root, left, left.root, { signal: controller.signal });
    await started;
    try {
      controller.abort(false);
      expect(await compareFuseInodes(right, right.root, right, right.root, {})).toBe(true);
    } finally { resume(); }
    await expect(pending).rejects.toBe(false);
    expect(pendingCall).toHaveBeenCalledOnce();
  });
});
