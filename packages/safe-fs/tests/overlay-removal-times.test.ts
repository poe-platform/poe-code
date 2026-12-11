import { expect, onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture(operation: "unlink" | "rmdir", merged = false) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); clock.mockRestore(); });
  const seed = createNodeFsBridge(lower), bridge = createNodeFsBridge(fs);
  await seed.mkdir("/parent");
  if (operation === "rmdir") await seed.mkdir("/parent/child");
  else await seed.writeFile("/parent/child", "value");
  await seed.writeFile("/parent/keep", "lower");
  if (merged) {
    const high = createNodeFsBridge(upper);
    await high.mkdir("/parent");
    await high.writeFile("/parent/upper", "upper");
  }
  return { fs, lower, upper, seed, bridge, clock };
}

for (const operation of ["unlink", "rmdir"] as const) {
  test.each([false, true])(`${operation} updates retained and fresh parent timestamps after whiteout, merged=%s`, async merged => {
    const { fs, lower, upper, seed, bridge, clock } = await fixture(operation, merged);
    const parent = await fs.lookup(fs.root, bytes("parent"));
    const before = await fs.getattr(parent.ino), lowerBefore = await statFusePath(lower, "/parent");
    clock.mockReturnValue(2100);
    await bridge[operation]("/parent/child");
    const after = await fs.getattr(parent.ino);
    expect(after).toMatchObject({ mtimeNs: 2100000000n, ctimeNs: 2100000000n, atimeNs: before.atimeNs });
    expect(after.revision).not.toBe(before.revision);
    await fs.forget(parent.ino, 1);
    // No caller retains the parent now: fresh path lookup must keep its metadata.
    expect(await bridge.stat("/parent")).toMatchObject({ mtimeMs: 2100, ctimeMs: 2100 });
    expect(await bridge.readdir("/parent")).toEqual(merged ? ["upper", "keep"] : ["keep"]);
    expect(await statFusePath(lower, "/parent")).toEqual(lowerBefore);
    expect(await seed.readdir("/parent")).toEqual(["child", "keep"]);
    if (!merged) await expect(createNodeFsBridge(upper).stat("/parent")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test(`${operation} receipts report committed parent timestamps`, async () => {
    const { fs, clock } = await fixture(operation);
    const parent = await fs.lookup(fs.root, bytes("parent")), child = await fs.lookup(parent.ino, bytes("child"));
    clock.mockReturnValue(2100);
    const receipt = await fs[operation]!(parent.ino, bytes("child"), { expected: child.attr.revision!, returnReceipt: true });
    expect(receipt?.entry.nlink).toBe(0n);
    expect(receipt?.parent).toEqual(await fs.getattr(parent.ino));
    expect(receipt?.parent).toMatchObject({ mtimeNs: 2100000000n, ctimeNs: 2100000000n });
    await fs.forget(child.ino, 1); await fs.forget(parent.ino, 1);
  });

  test(`${operation} failures preserve parent timestamps and contents`, async () => {
    const { fs, bridge, clock } = await fixture(operation);
    const parent = await fs.lookup(fs.root, bytes("parent"));
    const before = await fs.getattr(parent.ino);
    clock.mockReturnValue(2100);
    await expect(fs[operation]!(parent.ino, bytes("child"), { expected: before.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(bridge[operation]("/parent/missing")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs[operation]!(parent.ino, bytes("child"), { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(await fs.getattr(parent.ino)).toEqual(before);
    expect(await bridge.readdir("/parent")).toEqual(["child", "keep"]);
    await fs.forget(parent.ino, 1);
  });
}

test.each([false, true])("whiteout timestamps survive chmod and rename, and yield to later writes and utimes, merged=%s", async merged => {
  const { fs, seed, bridge, clock } = await fixture("unlink", merged);
  await seed.unlink("/parent/keep");
  clock.mockReturnValue(2100);
  await bridge.unlink("/parent/child");
  clock.mockReturnValue(3200);
  await bridge.chmod("/parent", 0o750);
  expect(await bridge.stat("/parent")).toMatchObject({ mtimeMs: 2100, ctimeMs: 3200 });
  await bridge.rename("/parent", "/moved");
  expect(await bridge.stat("/moved")).toMatchObject({ mtimeMs: 2100 });
  clock.mockReturnValue(4300);
  await bridge.writeFile("/moved/new", "value");
  expect(await bridge.stat("/moved")).toMatchObject({ mtimeMs: 4300, ctimeMs: 4300 });
  clock.mockReturnValue(5400);
  const parent = await fs.lookup(fs.root, bytes("moved"));
  await fs.setattr!(parent.ino, { mtimeNs: 1000000000n });
  expect(await bridge.stat("/moved")).toMatchObject({ mtimeMs: 1000, ctimeMs: 5400 });
  await fs.forget(parent.ino, 1);
});

test("recreated directories do not inherit removed whiteout parent timestamps", async () => {
  const { bridge, clock } = await fixture("unlink");
  clock.mockReturnValue(2100);
  await bridge.unlink("/parent/child");
  await bridge.unlink("/parent/keep");
  await bridge.rmdir("/parent");
  clock.mockReturnValue(3200);
  await bridge.mkdir("/parent");
  expect(await bridge.stat("/parent")).toMatchObject({ mtimeMs: 3200, ctimeMs: 3200 });
  expect(await bridge.readdir("/parent")).toEqual([]);
});

test("nonempty and unwritable directory removals leave parent timestamps unchanged", async () => {
  const { fs, lower, bridge, clock } = await fixture("rmdir");
  await createNodeFsBridge(lower).writeFile("/parent/child/nested", "value");
  const parent = await fs.lookup(fs.root, bytes("parent"));
  const before = await fs.getattr(parent.ino);
  clock.mockReturnValue(2100);
  await expect(bridge.rmdir("/parent/child")).rejects.toMatchObject({ code: "ENOTEMPTY" });
  expect(await fs.getattr(parent.ino)).toEqual(before);
  await createNodeFsBridge(lower).chmod("/parent", 0o500);
  const denied = await fs.getattr(parent.ino);
  clock.mockReturnValue(3200);
  await expect(bridge.unlink("/parent/keep")).rejects.toMatchObject({ code: "EACCES" });
  expect(await fs.getattr(parent.ino)).toEqual(denied);
  await fs.forget(parent.ino, 1);
});
