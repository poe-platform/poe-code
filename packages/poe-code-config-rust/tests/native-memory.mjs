import { afterEach } from "node:test";
import { createMockFs } from "@poe-code/config-mutations-rust/testing";
const owned = new Set();
export async function createFs(files = {}) {
  const fs = await createMockFs(files, "/home");
  owned.add(fs);
  return fs;
}
afterEach(async () => {
  const stores = [...owned]; owned.clear();
  for (const fs of stores) await fs.destroy();
});
