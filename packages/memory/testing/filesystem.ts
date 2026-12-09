import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { posixPath } from "@poe-code/safe-fs/contracts";
import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  readFuseDirectory
} from "@poe-code/safe-fs/runtime-core";
export let fs = createMemoryFuseFileSystem();
export async function resetFs(): Promise<void> {
  await fs.destroy();
  fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
}
export async function seedFs(files: Record<string, string | null>, target = fs): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdirFusePath(target, text === null ? name : posixPath.dirname(name), {
      recursive: true
    });
    if (text !== null) await writeFuseFile(target, name, new TextEncoder().encode(text));
  }
}
export async function readText(path: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, path));
}
export async function directoryNames(path: string): Promise<string[]> {
  return (await readFuseDirectory(fs, path)).map((entry) => new TextDecoder().decode(entry.name));
}

export async function createFs(files: Record<string, string | null> = {}) {
  const core = createMemoryFuseFileSystem();
  onTestFinished(() => core.destroy());
  await seedFs(files, core);
  return core;
}
