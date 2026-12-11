import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { dirname } from "node:path";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/core";

export function trackReads(fs: FuseFileSystem, reads: string[]): void {
  const paths = new Map<FuseInode, string>();
  const lookup = fs.lookup.bind(fs), open = fs.open.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    const parent = new TextDecoder().decode((await fs.getpath!(args[0])).bytes());
    paths.set(entry.ino, `${parent === "/" ? "" : parent}/${new TextDecoder().decode(args[1])}`);
    return entry;
  };
  fs.open = async (...args) => {
    reads.push(paths.get(args[0])!);
    return open(...args);
  };
  const openSnapshot = fs.openSnapshot?.bind(fs);
  if (openSnapshot) fs.openSnapshot = async (...args) => {
    reads.push(paths.get(args[0])!);
    return openSnapshot(...args);
  };
}

export async function createFixture(files: Record<string, string | Uint8Array | null>): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const fs = createMemoryFuseFileSystem();
  for (const [path, contents] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    if (contents === null) await mkdirFusePath(fs, path, { recursive: true });
    else await writeFuseFile(fs, path, typeof contents === "string" ? new TextEncoder().encode(contents) : contents);
  }
  return fs;
}

export async function snapshotFiles(fs: ReturnType<typeof createMemoryFuseFileSystem>, directory = "/"): Promise<Record<string, string | null>> {
  const files: Record<string, string | null> = {};
  for (const entry of await readFuseDirectory(fs, directory)) {
    const path = `${directory === "/" ? "" : directory}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)}`;
    if (entry.type === "directory") {
      const children = await snapshotFiles(fs, path);
      if (Object.keys(children).length === 0) files[path] = null;
      else Object.assign(files, children);
    } else {
      files[path] = new TextDecoder().decode(await readFuseFile(fs, path));
    }
  }
  return files;
}
