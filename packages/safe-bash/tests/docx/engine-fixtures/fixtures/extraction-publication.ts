import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";

export async function extractionPublication(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/packed", new Uint8Array());
  await writeFuseFile(fs, "/keep", new TextEncoder().encode("Retained"));
  return fs;
}
