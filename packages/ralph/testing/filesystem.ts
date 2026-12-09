import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { posixPath, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import {
  mkdirFusePath,
  readFuseFile,
  readFuseDirectory,
  writeFuseFile
} from "@poe-code/safe-fs/runtime-core";

export async function createFs(files: Record<string, string> = {}): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, text] of Object.entries(files)) {
    await mkdirFusePath(fs, posixPath.dirname(name), { recursive: true });
    await writeFuseFile(fs, name, new TextEncoder().encode(text));
  }
  return fs;
}

export async function readText(fs: FuseFileSystem, name: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, name));
}

export async function directoryNames(fs: FuseFileSystem, name: string): Promise<string[]> {
  return (await readFuseDirectory(fs, name)).map((entry) => new TextDecoder().decode(entry.name));
}
