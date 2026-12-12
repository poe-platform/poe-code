import { afterEach } from "node:test";
import path from "node:path";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";

const owned = new Set();
export async function createNativeFs(files = {}) {
  const fs = createMemoryFuseFileSystem();
  owned.add(fs);
  for (const [name, value] of Object.entries(files)) {
    await mkdirFusePath(fs, path.dirname(name), { recursive: true });
    await writeFuseFile(fs, name, new TextEncoder().encode(value));
  }
  return fs;
}
afterEach(async () => {
  const filesystems = [...owned];
  owned.clear();
  for (const fs of filesystems) await fs.destroy();
});
