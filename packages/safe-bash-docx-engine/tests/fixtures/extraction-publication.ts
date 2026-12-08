import { MemoryFileSystem } from "@poe-code/safe-fs/core";

export async function extractionPublication(input: Uint8Array) {
  const volume = new MemoryFileSystem();
  await volume.writeFile("/input", input);
  await volume.writeFile("/packed", new Uint8Array());
  await volume.writeFile("/keep", new TextEncoder().encode("Retained"));
  return { volume, fs: volume.fuse! };
}
