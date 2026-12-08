import { dirname } from "node:path";
import { MemoryFileSystem } from "../../../src/fs/memory/index.js";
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
}

export async function createFixture(files: Record<string, string | Uint8Array | null>): Promise<MemoryFileSystem> {
  const fs = new MemoryFileSystem();
  for (const [path, contents] of Object.entries(files)) {
    await fs.mkdir(dirname(path), { recursive: true });
    if (contents === null) await fs.mkdir(path, { recursive: true });
    else await fs.writeFile(path, typeof contents === "string" ? new TextEncoder().encode(contents) : contents);
  }
  return fs;
}

export async function snapshotFiles(fs: MemoryFileSystem, directory = "/"): Promise<Record<string, string | null>> {
  const files: Record<string, string | null> = {};
  for (const entry of await fs.readdir(directory)) {
    const path = `${directory === "/" ? "" : directory}/${entry.name}`;
    if (entry.type === "directory") {
      const children = await snapshotFiles(fs, path);
      if (Object.keys(children).length === 0) files[path] = null;
      else Object.assign(files, children);
    } else {
      files[path] = new TextDecoder().decode(await fs.readFile(path));
    }
  }
  return files;
}
