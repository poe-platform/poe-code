import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { dirname } from "node:path";
import { createStandardCommands } from "../../src/commands/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import type { InvocationFixture } from "./invocation-modes-cases.js";

export const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
export type Snapshot = Record<string, { file: string } | { link: string } | { directory: true }>;
export interface Observation { stdout: string; stderr: string; status: number; files: Snapshot }
export interface Reference { profiles: { name: string; version: string; records: { name: string; mode: "bash" | "sh"; result: Observation }[] }[] }

export async function virtualObservation(fixture: InvocationFixture, mode: "bash" | "sh"): Promise<Observation> {
  const fs = createMemoryFuseFileSystem();
  for (const [name, entry] of Object.entries(fixture.files ?? {})) {
    await mkdirFusePath(fs, dirname(`/${name}`), { recursive: true });
    if (entry.directory) await mkdirFusePath(fs, `/${name}`);
    else if (entry.link !== undefined) await symlinkFusePath(fs, entry.link, `/${name}`);
    else await writeFuseFile(fs, `/${name}`, entry.bytes ? Uint8Array.from(entry.bytes) : new TextEncoder().encode(entry.text ?? ""), { mode: entry.mode ?? 0o644 });
  }
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(createStandardCommands()), env: { PATH: "/usr/bin:/bin", LC_ALL: "C", LANG: "C", TZ: "UTC", PUBLIC: "exported" } });
  const result = await shell.exec([mode, ...fixture.args].map(quote).join(" "), { stdin: typeof fixture.stdin === "string" || fixture.stdin === undefined ? fixture.stdin ?? "" : Uint8Array.from(fixture.stdin), signal: AbortSignal.timeout(2000) });
  const snapshot: Snapshot = {};
  const visit = async (directory: string): Promise<void> => {
    for (const entry of (await readFuseDirectory(fs, directory)).sort((left, right) => new TextDecoder().decode(left.name).localeCompare(new TextDecoder().decode(right.name)))) {
      const path = `${directory === "/" ? "" : directory}/${new TextDecoder().decode(entry.name)}`;
      snapshot[path.slice(1)] = entry.type === "directory" ? { directory: true } : entry.type === "symlink" ? { link: await readlinkFusePath(fs, path) } : { file: Buffer.from(await readFuseFile(fs, path)).toString("base64") };
      if (entry.type === "directory") await visit(path);
    }
  };
  await visit("/");
  return { stdout: Buffer.from(result.stdoutBytes).toString("base64"), stderr: Buffer.from(result.stderrBytes).toString("base64"), status: result.exitCode, files: snapshot };
}
