import { mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { statFusePath, writeFuseFile, readFuseFile, openFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it, vi } from "vitest";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { PythonFileSystem } from "../src/python/index.js";
const bytes = (name: string) => new TextEncoder().encode(name);

it("Python unlink cannot remove a raced replacement directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  const service = new PythonFileSystem( fs, { cwd: "/" });
  await expect(service.dispatch({ op: "rm", args: ["/directory"] })).rejects.toMatchObject({ code: "EISDIR" });
  expect(await statFusePath(fs, "/directory")).toMatchObject({ type: "directory" });
  expect(typeof fs.unlink).toBe("function");
  await expect(fs.unlink!(fs.root, bytes("directory"))).rejects.toMatchObject({ code: "EISDIR" });
  await service.close();
});

it("ignores injected recursive options for unlink and preserves symlink targets", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  await writeFuseFile(fs, "/directory/file", new Uint8Array([1]));
  await expect(fs.unlink!(fs.root, bytes("directory"), { recursive: true } as never)).rejects.toMatchObject({ code: "EISDIR" });
  await symlinkFusePath(fs, "/directory", "/link");
  await fs.unlink!(fs.root, bytes("link"));
  expect(await readFuseFile(fs, "/directory/file")).toEqual(new Uint8Array([1]));
});


it("mount unlink preserves backend authority while readonly and quota cannot bypass policy", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const mount = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]);
  const readonly = createReadOnlyFuseFileSystem(mount);
  await expect(readonly.unlink!(readonly.root, bytes("file"))).rejects.toMatchObject({ code: "EROFS" });
  const quota = createQuotaFuseFileSystem((mount), { maxBytes: 1 });
  expect(typeof quota.unlink).toBe("function");
  const readonlyQuota = createQuotaFuseFileSystem(readonly, { maxBytes: 1 });
  await expect(readonlyQuota.unlink!(readonlyQuota.root, bytes("file"))).rejects.toMatchObject({ code: "EROFS" });
  const controller = new AbortController();
  controller.abort(false);
  await expect(quota.unlink!(quota.root, bytes("file"), { signal: controller.signal })).rejects.toBe(false);
  const retained = await openFuseFile(mount, "/file", { flag: "r" });
  await quota.unlink!(quota.root, bytes("file"));
  expect(await mount.getattr(retained.ino, retained.fh)).toMatchObject({ size: 1n, nlink: 0n });
  await retained.release();
});


it("scoped unlink charges operation admission and preserves cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const charge = vi.fn();
  const controller = new AbortController();
  const scoped = scopeFuseFileSystem(fs, charge, controller.signal);
  await scoped.unlink!(scoped.root, bytes("file"));
  expect(charge).toHaveBeenCalledTimes(1);
  await writeFuseFile(fs, "/file", new Uint8Array());
  controller.abort(false);
  await expect(scoped.unlink!(scoped.root, bytes("file"))).rejects.toBe(false);
  expect(await statFusePath(fs, "/file")).toMatchObject({ type: "file" });
});


it("default device view forwards canonical unlink and protects reserved devices", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  await symlinkFusePath(fs, "/dev/null", "/alias");
  const devices = createDeviceFuseFileSystem(fs);
  const service = new PythonFileSystem( devices, { cwd: "/" });
  await service.dispatch({ op: "rm", args: ["/file"] });
  await service.dispatch({ op: "rm", args: ["/alias"] });
  await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(service.dispatch({ op: "rm", args: ["/dev/null"] })).rejects.toMatchObject({ code: "EBUSY" });
  await expect(service.dispatch({ op: "rm", args: ["/dev"] })).rejects.toMatchObject({ code: "EBUSY" });
  expect(await statFusePath(devices, "/dev/null")).toMatchObject({ type: "character" });
  await service.close();
});
