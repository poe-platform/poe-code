import { MemoryFileSystem } from "@poe-code/safe-fs/core";

export async function publication(bytes: Uint8Array, fail = false) {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input.docx", bytes);
  await memory.mkdir("/out");
  const core = memory.fuse!;
  let publications = 0;
  const fs = {
    ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      if (fail && publications++ === 1) throw new Error("Original second publication failure");
      return core.publish!(...args);
    }
  };
  return { fs, volume: memory };
}
