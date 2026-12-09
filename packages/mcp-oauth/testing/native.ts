import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
export function createFs() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  return fs;
}
