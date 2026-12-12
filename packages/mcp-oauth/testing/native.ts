import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
export function createFs() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  return fs;
}
