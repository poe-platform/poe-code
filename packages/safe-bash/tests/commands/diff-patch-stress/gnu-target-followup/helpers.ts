import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { instrument, invoke, memory } from "../safety/helpers.js";
export const sentinel = "followup sentinel: unchanged\n";
export interface NamespaceEntry { path: string; type: string; hex?: string; link?: string }
export interface Probe { id: string; args: readonly string[]; input: string; files: Readonly<Record<string, string>> }
export const sha256 = (text: string | Uint8Array): string => createHash("sha256").update(text).digest("hex");

export async function virtualNamespace(fs: FuseFileSystem): Promise<NamespaceEntry[]> {
  const entries: NamespaceEntry[] = [];
  async function visit(path: string): Promise<void> {
    const stat = await statFusePath(fs, path, { followFinal: false });
    const entry: NamespaceEntry = { path, type: stat.type };
    if (stat.type === "symlink") {
      assert(fs.readlink, "full namespace inspection requires readlink for symlinks");
      entry.link = await readlinkFusePath(fs, path);
    }
    else if (stat.type === "file") entry.hex = Buffer.from(await readFuseFile(fs, path)).toString("hex");
    entries.push(entry);
    if (stat.type === "directory") for (const name of (await readFuseDirectory(fs, path)).map(item => Buffer.from(item.name).toString()).sort()) await visit(`${path === "/" ? "" : path}/${name}`);
  }
  await visit("/");
  return entries;
}

export async function virtualProbe(probe: Probe, args = probe.args) {
  const backing = await memory({});
  for (const [path, data] of Object.entries({ "/sentinel": sentinel, ...probe.files })) {
    await mkdirFusePath(backing, dirname(path), { recursive: true });
    await writeFuseFile(backing, path, Buffer.from(data));
  }
  const before = await virtualNamespace(backing);
  const observed = instrument(backing);
  const result = await invoke(observed.fs, "patch", { args, input: probe.input });
  return { ...result, before, after: await virtualNamespace(backing), mutations: observed.mutations() };
}
