import { expect, onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

for (const layer of ["upper", "lower", "merged"] as const) {
  for (const api of ["inode", "bridge"] as const) {
    test.each([0o000, 0o100, 0o200, 0o300, 0o400, 0o500, 0o600, 0o700])(
      `${api} rmdir removes an empty ${layer} directory with mode %i`, async mode => {
        const { fs, upper, lower } = fixture();
        if (layer !== "lower") await upper.mkdir!(upper.root, bytes("empty"), mode);
        const original = layer !== "upper" ? await lower.mkdir!(lower.root, bytes("empty"), mode) : undefined;
        if (api === "inode") await fs.rmdir!(fs.root, bytes("empty"));
        else await createNodeFsBridge(fs).rmdir("/empty");
        await expect(fs.lookup(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "ENOENT" });
        if (original) expect((await lower.lookup(lower.root, bytes("empty"))).attr).toEqual(original.attr);
      });
  }

  test.each([0o000, 0o400])(`rmdir rejects nonempty ${layer} directories with mode %i`, async mode => {
    const { fs, upper, lower } = fixture();
    for (const backend of layer === "merged" ? [upper, lower] : [layer === "upper" ? upper : lower]) {
      const directory = await backend.mkdir!(backend.root, bytes("full"), 0o700);
      await backend.mkdir!(directory.ino, bytes("child"), 0o700);
      await backend.setattr!(directory.ino, { mode });
    }
    await expect(fs.rmdir!(fs.root, bytes("full"))).rejects.toMatchObject({ code: "ENOTEMPTY" });
    expect((await fs.lookup(fs.root, bytes("full"))).attr.mode! & 0o777).toBe(mode);
  });

  test.each([0o400, 0o500, 0o600])(`rmdir preserves ${layer} children when parent mode %i denies mutation`, async mode => {
    const { fs, upper, lower } = fixture();
    for (const backend of layer === "merged" ? [upper, lower] : [layer === "upper" ? upper : lower]) {
      const parent = await backend.mkdir!(backend.root, bytes("parent"), 0o700);
      await backend.mkdir!(parent.ino, bytes("empty"), 0);
      await backend.setattr!(parent.ino, { mode });
    }
    const parent = await fs.lookup(fs.root, bytes("parent"));
    await expect(fs.rmdir!(parent.ino, bytes("empty"))).rejects.toMatchObject({ code: "EACCES" });
    for (const backend of layer === "merged" ? [upper, lower] : [layer === "upper" ? upper : lower]) {
      const stored = await backend.lookup(backend.root, bytes("parent"));
      await backend.setattr!(stored.ino, { mode: 0o700 });
      expect((await backend.lookup(stored.ino, bytes("empty"))).attr.mode! & 0o777).toBe(0);
    }
  });
}

test.each([false, true])("rmdir ignores whiteouted lower children with unreadable directories, merged=%s", async merged => {
  const { fs, upper, lower } = fixture();
  const directory = await lower.mkdir!(lower.root, bytes("directory"), 0o700);
  await lower.mkdir!(directory.ino, bytes("hidden"), 0o700);
  if (merged) await upper.mkdir!(upper.root, bytes("directory"), 0o700);
  const visible = await fs.lookup(fs.root, bytes("directory"));
  await fs.rmdir!(visible.ino, bytes("hidden"));
  await lower.setattr!(directory.ino, { mode: 0 });
  if (merged) {
    const high = await upper.lookup(upper.root, bytes("directory"));
    await upper.setattr!(high.ino, { mode: 0 });
  }
  const original = await lower.getattr(directory.ino);
  await fs.rmdir!(fs.root, bytes("directory"));
  await expect(fs.lookup(fs.root, bytes("directory"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await lower.getattr(directory.ino)).toEqual(original);
  await lower.setattr!(directory.ino, { mode: 0o700 });
  expect((await lower.lookup(directory.ino, bytes("hidden"))).attr.type).toBe("directory");
});

test.each([false, true])("rmdir rejects a lower revision change before commit, merged=%s", async merged => {
  const { fs, upper, lower } = fixture();
  const directory = await lower.mkdir!(lower.root, bytes("empty"), 0);
  if (merged) await upper.mkdir!(upper.root, bytes("empty"), 0);
  const access = upper.access.bind(upper);
  const spy = vi.spyOn(upper, "access").mockImplementation(async (...args) => {
    await access(...args);
    if (args[1] !== 3) return;
    spy.mockRestore();
    await lower.setattr!(directory.ino, { mode: 0o700 });
    await lower.mkdir!(directory.ino, bytes("late"), 0o700);
    await lower.setattr!(directory.ino, { mode: 0 });
  });
  await expect(fs.rmdir!(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "EAGAIN" });
  expect((await fs.lookup(fs.root, bytes("empty"))).attr.type).toBe("directory");
  await lower.setattr!(directory.ino, { mode: 0o700 });
  expect((await lower.lookup(directory.ino, bytes("late"))).attr.type).toBe("directory");
});


test.each(["upper", "lower", "merged"] as const)("conditional rmdir returns a receipt for unreadable %s directories", async layer => {
  const { fs, upper, lower } = fixture();
  if (layer !== "lower") await upper.mkdir!(upper.root, bytes("empty"), 0);
  if (layer !== "upper") await lower.mkdir!(lower.root, bytes("empty"), 0);
  const entry = await fs.lookup(fs.root, bytes("empty"));
  const receipt = await fs.rmdir!(fs.root, bytes("empty"), { expected: entry.attr.revision!, returnReceipt: true });
  expect(receipt?.entry.nlink).toBe(0n);
  expect(receipt?.parent.type).toBe("directory");
  await expect(fs.lookup(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "ENOENT" });
});

test.each(["scoped", "readonly"] as const)("rmdir inspects an unreadable %s memory lower", async kind => {
  const { lower, upper } = fixture();
  const entry = await lower.mkdir!(lower.root, bytes("empty"), 0);
  const wrapped = kind === "readonly" ? createReadOnlyFuseFileSystem(lower)
    : scopeFuseFileSystem(lower, () => {}, new AbortController().signal);
  const fs = createOverlayFuseFileSystem({ upper, lower: wrapped });
  onTestFinished(async () => { await fs.destroy(); await wrapped.destroy(); });
  await fs.rmdir!(fs.root, bytes("empty"));
  await expect(fs.lookup(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await lower.getattr(entry.ino)).toEqual(entry.attr);
});

test.each(["upper", "lower"] as const)("rmdir explicitly refuses unreadable opaque %s layers", async layer => {
  const { upper, lower } = fixture();
  const backend = layer === "upper" ? upper : lower;
  const original = await backend.mkdir!(backend.root, bytes("empty"), 0);
  const fs = createOverlayFuseFileSystem(layer === "upper" ? { upper: { ...upper }, lower } : { upper, lower: { ...lower } });
  onTestFinished(() => fs.destroy());
  await expect(fs.rmdir!(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "ENOTSUP" });
  expect((await fs.lookup(fs.root, bytes("empty"))).attr.mode! & 0o777).toBe(0);
  expect(await backend.getattr(original.ino)).toEqual(original.attr);
});

test("rmdir respects opacity after recreating a removed lower directory", async () => {
  const { fs, lower } = fixture();
  const directory = await lower.mkdir!(lower.root, bytes("empty"), 0o700);
  await fs.rmdir!(fs.root, bytes("empty"));
  await lower.mkdir!(directory.ino, bytes("hidden"), 0o700);
  await fs.mkdir!(fs.root, bytes("empty"), 0);
  await fs.rmdir!(fs.root, bytes("empty"));
  await expect(fs.lookup(fs.root, bytes("empty"))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await lower.lookup(directory.ino, bytes("hidden"))).attr.type).toBe("directory");
});
