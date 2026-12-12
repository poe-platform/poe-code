import { afterEach } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
const stores = new Set();
export function memory() {
  const fs = createMemoryFuseFileSystem();
  stores.add(fs);
  return fs;
}
afterEach(async () => {
  try { await Promise.all([...stores].map(fs => fs.destroy())); }
  finally { stores.clear(); }
});
