import { onTestFinished } from "vitest";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createMockFs } from "@poe-code/config-mutations/testing";

export async function createFs(files: Record<string, string> = {}, homeDir = "/home/test") {
  const fs = await createMockFs(files, homeDir);
  onTestFinished(() => fs.destroy());
  return fs;
}

export async function readText(fs: FuseFileSystem, path: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, path));
}
