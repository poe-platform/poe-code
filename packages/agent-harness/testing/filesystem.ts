import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { posixPath, type FuseFileSystem, type ResolvedFusePath } from "@poe-code/safe-fs/contracts";
import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  readFuseDirectory,
  statFusePath,
  resolveFusePath,
  rootFuseFileSystem
} from "@poe-code/safe-fs/runtime-core";

export async function seedFs(
  fs: FuseFileSystem,
  files: Record<string, string | null>
): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdirFusePath(fs, text === null ? name : posixPath.dirname(name), { recursive: true });
    if (text !== null) await writeFuseFile(fs, name, new TextEncoder().encode(text));
  }
}

export async function createFs(
  files: Record<string, string | null> = {},
  cwd = "/"
): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  let root: ResolvedFusePath | undefined = undefined;
  onTestFinished(async () => {
    try {
      await root?.forget();
    } finally {
      await fs.destroy();
    }
  });
  await seedFs(fs, files);
  if (cwd === "/") return fs;
  root = await resolveFusePath(fs, cwd);
  return rootFuseFileSystem(fs, root);
}

export async function readText(fs: FuseFileSystem, path: string): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, path));
}

export async function exists(fs: FuseFileSystem, path: string): Promise<boolean> {
  try {
    await statFusePath(fs, path);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

export async function directoryNames(fs: FuseFileSystem, path: string): Promise<string[]> {
  return (await readFuseDirectory(fs, path)).map((entry) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)
  );
}

export async function snapshotFs(fs: FuseFileSystem, path = "/"): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readFuseDirectory(fs, path)) {
    const name = posixPath.join(
      path,
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)
    );
    if (entry.type === "directory") Object.assign(result, await snapshotFs(fs, name));
    else if (entry.type === "file") result[name] = await readText(fs, name);
  }
  return result;
}
