import { accessFusePath, openFuseFile, readFuseFile, readFuseFileStream, readlinkFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { afterEach, expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { toByteSource } from "../src/contracts/io.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { Shell } from "../../safe-bash/src/shell/index.js";

vi.mock("poe-code/safe-fs/core", () => import("../src/core.js"));

const bytes = (value: string) => new TextEncoder().encode(value);
const owned: FuseFileSystem[] = [];
afterEach(async () => { for (const fs of owned.splice(0).reverse()) await fs.destroy(); });

async function fixture(historical = true) {
  const root = createMemoryFuseFileSystem();
  owned.push(root);
  if (historical) {
    await mkdirFusePath(root, "/dev");
    await writeFuseFile(root, "/dev/null", bytes("historical"));
  }
  await writeFuseFile(root, "/ordinary", bytes("ordinary"));
  await symlinkFusePath(root, "/dev/null", "/alias");
  await symlinkFusePath(root, "dev/null", "/relative");
  await symlinkFusePath(root, "/dev", "/devices");
  const other = createMemoryFuseFileSystem();
  owned.push(other);
  await writeFuseFile(other, "/ordinary", bytes("readonly"));
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/other", core: other, readOnly: true }]);
  owned.push(mounted);
  const mutations = ["create", "write", "append", "unlink", "rmdir", "rename", "mkdir", "symlink", "link", "setattr"] as const;
  const spies = mutations.map(method => vi.spyOn(root, method));
  return { root, mounted, untouched() { for (const spy of spies) expect(spy).not.toHaveBeenCalled(); } };
}

it("masks aliases in a mixed mount with a read-only route", async () => {
  const { root, mounted, untouched } = await fixture();
  const view = createDeviceFuseFileSystem(mounted);
  owned.push(view);
  for (const path of ["/alias", "/relative", "/devices/null"]) {
    expect(await readFuseFile(view, path)).toEqual(new Uint8Array());
    expect(await readFuseFileStream(view, path).next()).toMatchObject({ done: true });
    const handle = await openFuseFile(view, path, { flag: "r" });
    try {
      expect(await view.read(handle.ino, handle.fh, 0n, 65536)).toEqual(new Uint8Array());
      expect(await view.getattr(handle.ino, handle.fh)).toMatchObject({ type: "character", size: 0n });
      expect(await view.fileInfo!(handle.ino, handle.fh)).toMatchObject({ seekable: true });
    } finally { await handle.release(); }
    await accessFusePath(view, path, 2);
    const alias = await statFusePath(view, path), device = await statFusePath(view, "/dev/null");
    expect(alias.identityDomain).toBe(device.identityDomain);
    expect([alias.dev, alias.ino]).toEqual([device.dev, device.ino]);
  }
  untouched();
  expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
});

for (const quota of [false, true]) it(`discards alias writes and copies without historical-row mutations, quota=${quota}`, async () => {
  const { root, mounted, untouched } = await fixture();
  const backing = quota ? createQuotaFuseFileSystem(mounted, { maxBytes: 0 }) : mounted;
  if (quota) owned.push(backing);
  const view = createDeviceFuseFileSystem(backing);
  owned.push(view);
  for (const path of ["/alias", "/relative", "/devices/null"]) {
    await writeFuseFile(view, path, bytes("must-discard"));
    await writeFuseFile(view, path, bytes("must-discard"), { flag: "a" });
    await writeFuseFile(view, path, toByteSource("must-discard"));
    await writeFuseFile(view, path, readFuseFileStream(view, "/ordinary"));
    for (const flag of ["wx", "ax"] as const) await expect(writeFuseFile(view, path, bytes("x"), { flag })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(writeFuseFile(view, path, readFuseFileStream(view, "/ordinary"), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  }
  untouched();
  expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
});

for (const historical of [false, true]) it(`resolves readonly existing aliases with symlink creation disabled, historical=${historical}`, async () => {
  const { root, mounted, untouched } = await fixture(historical);
  const readonly = createReadOnlyFuseFileSystem(mounted);
  const view = createDeviceFuseFileSystem(readonly);
  owned.push(readonly, view);
  for (const path of ["/alias", "/relative", "/devices/null"]) {
    expect(await readFuseFile(view, path)).toEqual(new Uint8Array());
    await writeFuseFile(view, path, bytes("discard"));
    await writeFuseFile(view, path, toByteSource("discard"));
  }
  await expect(writeFuseFile(view, "/ordinary", bytes("forbidden"))).rejects.toMatchObject({ code: "EROFS" });
  await expect(accessFusePath(view, "/ordinary", 2)).rejects.toMatchObject({ code: "EROFS" });
  untouched();
  if (historical) expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
  else await expect(statFusePath(root, "/dev")).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves ordinary routing and final symlink entry mutations in a mixed mount", async () => {
  const { root, mounted } = await fixture();
  const view = createDeviceFuseFileSystem(mounted);
  owned.push(view);
  expect(await readFuseFile(view, "/ordinary")).toEqual(bytes("ordinary"));
  const actual = await statFusePath(view, "/ordinary"), backing = await statFusePath(mounted, "/ordinary");
  expect(actual.identityDomain).toBe(backing.identityDomain);
  expect([actual.dev, actual.ino]).toEqual([backing.dev, backing.ino]);
  await writeFuseFile(view, "/ordinary", bytes("changed"));
  await expect(writeFuseFile(view, "/other/ordinary", bytes("forbidden"))).rejects.toMatchObject({ code: "EROFS" });
  expect(await statFusePath(view, "/alias", { followFinal: false })).toMatchObject({ type: "symlink" });
  expect(await readlinkFusePath(view, "/alias")).toBe("/dev/null");
  await renameFusePath(view, "/alias", "/moved");
  expect(await readFuseFile(view, "/moved")).toEqual(new Uint8Array());
  await removeFusePath(view, "/moved");
  await expect(statFusePath(root, "/moved", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  await expect(removeFusePath(view, "/devices/null")).rejects.toMatchObject({ code: "EBUSY" });
  await expect(writeFuseFile(view, "/devices/null/../ordinary", bytes("forbidden"))).rejects.toMatchObject({ code: "ENOTDIR" });
  expect(await readFuseFile(root, "/ordinary")).toEqual(bytes("changed"));
  expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
});

for (const code of ["ENOTSUP", "ENOENT"] as const) it(`fails closed for a discovered symlink with ${code} readlink`, async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "/dev/null", "/alias");
  const read = vi.spyOn(backing, "read"), write = vi.spyOn(backing, "write");
  vi.spyOn(backing, "readlink").mockRejectedValue(new FsError(code));
  const view = createDeviceFuseFileSystem(backing);
  owned.push(backing, view);
  await expect(readFuseFile(view, "/alias")).rejects.toMatchObject({ code });
  await expect(writeFuseFile(view, "/alias", bytes("discard"))).rejects.toMatchObject({ code });
  expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
});

it("does not fall back when metadata becomes unsupported after a discovered alias", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "/opaque", "/alias");
  const lookup = backing.lookup;
  vi.spyOn(backing, "lookup").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]) === "opaque") throw new FsError("ENOTSUP");
    return lookup(...args);
  });
  const read = vi.spyOn(backing, "read"), write = vi.spyOn(backing, "write");
  const view = createDeviceFuseFileSystem(backing);
  owned.push(backing, view);
  await expect(readFuseFile(view, "/alias")).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(writeFuseFile(view, "/alias", bytes("discard"))).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
});

it("protects mixed-mount aliases at the actual Shell filesystem boundary", async () => {
  const { root, mounted, untouched } = await fixture();
  const shell = new Shell({ fs: mounted });
  shell.register({ name: "probe", async execute({ fs, stdout }) {
    await stdout.write(await readFuseFile(fs, "/alias"));
    await writeFuseFile(fs, "/alias", bytes("must-discard"));
    return { exitCode: 0 };
  } });
  shell.register({ name: "emit", async execute({ stdout }) { await stdout.write(bytes("must-discard")); return { exitCode: 0 }; } });
  try {
    const result = await shell.exec("probe; emit >> /alias");
    expect(result.exitCode).toBe(0); expect(result.stdout).toBe(""); expect(result.stderr).toBe("");
    untouched();
    expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
  } finally { await shell.dispose(); }
});
