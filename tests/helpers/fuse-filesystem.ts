import { posixPath } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import {
  mkdirFusePath,
  readFuseDirectory,
  readFuseFile,
  writeFuseFile
} from "@poe-code/safe-fs/runtime-core";
import { onTestFinished } from "vitest";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";

export async function createFs(files: Record<string, string> = {}): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, text] of Object.entries(files)) {
    await mkdirFusePath(fs, posixPath.dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  return fs;
}

export async function readText(fs: FuseFileSystem, path: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, path));
}

export async function directoryNames(fs: FuseFileSystem, path: string): Promise<string[]> {
  return (await readFuseDirectory(fs, path)).map((entry) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)
  );
}

/** Observe directory spellings for fault injection; operations retain native authority. */
export async function entryPath(
  fs: FuseFileSystem,
  parent: FuseInode,
  name: Uint8Array
): Promise<string> {
  const directory = new TextDecoder().decode((await fs.getpath!(parent)).bytes());
  return (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
}
