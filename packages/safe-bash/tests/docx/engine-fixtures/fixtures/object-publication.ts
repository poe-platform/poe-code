import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished } from "vitest";

export async function publication(bytes: Uint8Array, fail = false) {
  const backing = createMemoryFuseFileSystem();
  onTestFinished(() => backing.destroy());
  await writeFuseFile(backing, "/input.docx", bytes);
  await mkdirFusePath(backing, "/out");
  let publications = 0;
  const fs = {
    ...backing,
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (fail && publications++ === 1) throw new Error("Original second publication failure");
      return backing.publish!(...args);
    }
  };
  return { fs, backing };
}
