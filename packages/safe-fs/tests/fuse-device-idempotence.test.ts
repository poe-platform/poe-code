import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
it("reuses a plain overlay and its inode domain while keeping descriptor and standalone views distinct", async () => {
  const memory = createMemoryFuseFileSystem();
  const device = createDeviceFuseFileSystem(memory);
  expect(createDeviceFuseFileSystem(device)).toBe(device);
  const entry = await resolveFusePath(device, "/dev/null");
  try { expect(await createDeviceFuseFileSystem(device).getattr(entry.ino)).toMatchObject({ type: "character", size: 0n }); }
  finally { await entry.forget(); }
  const descriptors = createDeviceFuseFileSystem(device, new Map());
  expect(descriptors).not.toBe(device);
  const directory = await resolveFusePath(descriptors, "/dev/fd");
  expect(directory.attr.type).toBe("directory");
  await directory.forget();
  const standalone = createDeviceFuseFileSystem();
  const overlay = createDeviceFuseFileSystem(standalone);
  expect(overlay).not.toBe(standalone);
  const nullDevice = await resolveFusePath(overlay, "/dev/null");
  await nullDevice.forget();
  await descriptors.destroy(); await overlay.destroy(); await standalone.destroy();
  await device.destroy(); await memory.destroy();
});
