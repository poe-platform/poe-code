import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../memory/index.js";
import { createMountFuseFileSystem } from "./fuse.js";
import { scopeFuseFileSystem } from "../fuse-scoped.js";
import { openFuseFile, resolveFusePath, writeFuseFile } from "../fuse-runtime.js";
import { createDeviceFuseFileSystem } from "../devices/fuse.js";
import { createOverlayFuseFileSystem } from "../overlay/fuse.js";

it("forwards inode metadata and control through mounted and scoped retained handles", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/tool", new Uint8Array([1]));
  core.getxattr = vi.fn(async () => new Uint8Array([2]));
  core.listxattr = vi.fn(async () => ["user.mcp.name"]);
  core.ioctl = vi.fn(async (ino, fh, operation, input) => {
    expect(await core.read(ino, fh, 0n, 1)).toEqual(new Uint8Array([1]));
    expect(operation).toBe("mcpfs/call"); return input.slice();
  });
  const root = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mcp", core, readOnly: true }]);
  const controller = new AbortController();
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower: mounted, maxBufferBytes: 1024 });
  const devices = createDeviceFuseFileSystem(overlay);
  const scoped = scopeFuseFileSystem(devices, () => {}, controller.signal);
  const entry = await resolveFusePath(scoped, "/mcp/tool");
  expect(await scoped.getxattr!(entry.ino, "user.mcp.name")).toEqual(new Uint8Array([2]));
  expect(await scoped.listxattr!(entry.ino)).toEqual(["user.mcp.name"]);
  await entry.forget();
  const opened = await openFuseFile(scoped, "/mcp/tool", { flag: "r" });
  expect(await scoped.ioctl!(opened.ino, opened.fh, "mcpfs/call", new Uint8Array([3]))).toEqual(new Uint8Array([3]));
  await opened.release();
  await expect(scoped.ioctl!(opened.ino, opened.fh, "mcpfs/call", new Uint8Array())).rejects.toMatchObject({ code: "EBADF" });
  expect(core.ioctl).toHaveBeenCalledTimes(1);
  await scoped.destroy(); await devices.destroy(); await overlay.destroy(); await upper.destroy(); await mounted.destroy(); await core.destroy(); await root.destroy();
});
