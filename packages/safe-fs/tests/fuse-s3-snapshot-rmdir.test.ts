import { expect, it, vi } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { mkdirFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { Shell } from "../../safe-bash/src/core.js";
import { findCommands } from "safe-bash-command-find";

it("mounts retain the S3 removal profile only for writable routes", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const readonly = createReadOnlyFuseFileSystem(storage);
  const mount = createMountFuseFileSystem([
    { path: "/", core: storage, readOnly: false },
    { path: "/readonly", core: storage, readOnly: true }
  ]);
  try {
    expect(await statFusePath(mount, "/")).toMatchObject({ snapshotRmdir: true });
    expect(await statFusePath(mount, "/readonly")).not.toMatchObject({ snapshotRmdir: true });
    expect(await statFusePath(readonly, "/")).not.toMatchObject({ snapshotRmdir: true });
  } finally { await mount.destroy(); await readonly.destroy(); await storage.destroy(); }
});

it("find refuses the S3 snapshot-removal profile before deleting a directory", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const shell = new Shell({ fs: storage }).use(findCommands());
  try {
    await mkdirFusePath(storage, "/empty");
    expect(await statFusePath(storage, "/")).toMatchObject({ snapshotRmdir: true });
    const remove = vi.spyOn(storage, "rmdir");
    const result = await shell.exec("find /empty -delete");
    expect(result.exitCode).toBe(1);
    expect(remove).not.toHaveBeenCalled();
    expect((await statFusePath(storage, "/empty")).type).toBe("directory");
  } finally { await shell.dispose(); await storage.destroy(); }
});

it("S3 marker removal preserves a child arriving after the emptiness snapshot", async () => {
  const transport = new MockS3Client({ buckets: ["test"] });
  const storage = createS3FuseFileSystem({ transport, bucket: "test" });
  const payload = Uint8Array.of(0, 128, 255);
  try {
    await mkdirFusePath(storage, "/empty");
    const remove = transport.deleteObject.bind(transport);
    vi.spyOn(transport, "deleteObject").mockImplementationOnce(async (input, options) => {
      expect(input.Key).toBe("empty/");
      await transport.putObject({ Bucket: "test", Key: "empty/late", Body: payload });
      return remove(input, options);
    });
    await rmdirFusePath(storage, "/empty");
    expect(await readFuseFile(storage, "/empty/late")).toEqual(payload);
    expect(await statFusePath(storage, "/empty")).toMatchObject({ implicitDirectory: true });
  } finally { await storage.destroy(); }
});

it("S3 marker removal requires the marker in its completed listing", async () => {
  const transport = new MockS3Client({ buckets: ["test"] });
  await transport.putObject({ Bucket: "test", Key: "empty/", Body: new Uint8Array() });
  const storage = createS3FuseFileSystem({ transport, bucket: "test" });
  vi.spyOn(transport, "listObjectsV2").mockResolvedValue({ Contents: [], IsTruncated: false });
  const remove = vi.spyOn(transport, "deleteObject");
  try {
    await expect(rmdirFusePath(storage, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
    expect(remove).not.toHaveBeenCalled();
    await expect(transport.headObject({ Bucket: "test", Key: "empty/" })).resolves.toMatchObject({ ContentLength: 0 });
  } finally { await storage.destroy(); }
});

it("S3 marker removal bounds empty listing pages before deletion", async () => {
  const transport = new MockS3Client({ buckets: ["test"] });
  await transport.putObject({ Bucket: "test", Key: "empty/", Body: new Uint8Array() });
  const storage = createS3FuseFileSystem({ transport, bucket: "test", maxListEntries: 1 });
  let pages = 0;
  vi.spyOn(transport, "listObjectsV2").mockImplementation(async () => {
    // Bound the failing implementation as well as the fixed one.
    if (++pages > 2) throw new Error("listing exceeded its page budget");
    return { Contents: [], IsTruncated: true, NextContinuationToken: String(pages) };
  });
  const remove = vi.spyOn(transport, "deleteObject");
  try {
    await expect(rmdirFusePath(storage, "/empty")).rejects.toMatchObject({ code: "EFBIG" });
    expect(pages).toBe(2);
    expect(remove).not.toHaveBeenCalled();
    await expect(transport.headObject({ Bucket: "test", Key: "empty/" })).resolves.toMatchObject({ ContentLength: 0 });
  } finally { await storage.destroy(); }
});
