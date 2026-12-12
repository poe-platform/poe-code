import { onTestFinished } from "vitest";
import { posixPath, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { readFuseDirectory, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createMockFs as seed } from "@poe-code/config-mutations/testing";

export async function createFs(files: Record<string, string> = {}, homeDir = "/home/test") {
  const fs = await seed(files, homeDir);
  onTestFinished(() => fs.destroy());
  return fs;
}

export async function readText(fs: FuseFileSystem, path: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, path));
}

export async function readTree(fs: FuseFileSystem, path = "/"): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readFuseDirectory(fs, path)) {
    const child = posixPath.join(path, new TextDecoder().decode(entry.name));
    if (entry.type === "directory") Object.assign(files, await readTree(fs, child));
    else if (entry.type === "file") files[child] = await readText(fs, child);
  }
  return files;
}
