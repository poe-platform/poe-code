import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { mkdirFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";
import { Shell } from "../../safe-bash/src/core.js";
import { findCommands } from "safe-bash-command-find";

it("retains the S3 directory-removal profile through mounts and read-only views", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const strict = createMemoryFuseFileSystem();
  const readonly = createReadOnlyFuseFileSystem(storage);
  const mount = createMountFuseFileSystem([
    { path: "/", core: strict, readOnly: false },
    { path: "/remote", core: storage, readOnly: false },
    { path: "/readonly", core: readonly, readOnly: true }
  ]);
  try {
    expect(await statFusePath(storage, "/")).toMatchObject({ snapshotRmdir: true });
    expect(await statFusePath(mount, "/remote")).toMatchObject({ snapshotRmdir: true });
    expect(await statFusePath(mount, "/")).not.toMatchObject({ snapshotRmdir: true });
    expect(await statFusePath(mount, "/readonly")).not.toMatchObject({ snapshotRmdir: true });
  } finally { await mount.destroy(); await readonly.destroy(); await storage.destroy(); await strict.destroy(); }
});

it("find refuses snapshot directory removal before delegating while strict paths still work", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const strict = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  await mkdirFusePath(strict, "/empty");
  const mount = createMountFuseFileSystem([
    { path: "/", core: strict, readOnly: false },
    { path: "/remote", core: storage, readOnly: false }
  ]);
  const remove = vi.spyOn(storage, "rmdir");
  const shell = new Shell({ fs: mount }).use(findCommands());
  try {
    const refused = await shell.exec("find /remote/empty -delete");
    expect(refused.exitCode).toBe(1);
    expect(remove).not.toHaveBeenCalled();
    expect((await statFusePath(storage, "/empty")).type).toBe("directory");
    const deleted = await shell.exec("find /empty -delete");
    expect(deleted.exitCode, deleted.stderr).toBe(0);
    await expect(statFusePath(strict, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await shell.dispose(); await mount.destroy(); await storage.destroy(); await strict.destroy(); }
});

for (const side of ["upper", "lower"] as const) for (const late of [false, true]) {
  it(`overlay refuses snapshot upper removal of a ${side} directory with late profile=${late}`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    await mkdirFusePath(side === "upper" ? upper : lower, "/empty");
    let snapshot = !late;
    const getattr = upper.getattr;
    upper.getattr = async (...args) => ({ ...await getattr(...args), snapshotRmdir: snapshot });
    const visible = side === "upper" ? upper : lower;
    const readdir = visible.readdir;
    vi.spyOn(visible, "readdir").mockImplementation(async (...args) => {
      const page = await readdir(...args);
      snapshot = true;
      return page;
    });
    const remove = vi.spyOn(upper, "rmdir");
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    try {
      await expect(rmdirFusePath(overlay, "/empty")).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(remove).not.toHaveBeenCalled();
      expect((await statFusePath(overlay, "/empty")).type).toBe("directory");
      expect(await statFusePath(overlay, "/")).not.toMatchObject({ snapshotRmdir: true });
    } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

it("a strict overlay upper can hide a snapshot lower without delegating lower removal", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/empty");
  const getattr = lower.getattr;
  lower.getattr = async (...args) => ({ ...await getattr(...args), snapshotRmdir: true });
  const remove = vi.spyOn(lower, "rmdir");
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await rmdirFusePath(overlay, "/empty");
    expect(remove).not.toHaveBeenCalled();
    await expect(statFusePath(overlay, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await statFusePath(lower, "/empty")).type).toBe("directory");
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});
