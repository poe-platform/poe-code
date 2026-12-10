import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { Shell } from "../../src/shell/index.js";
import { quote } from "./invocation-closure-native.js";
import type { SubstringCase } from "./substring-cases.js";

export const substringLocales = ["C", "en_US.UTF-8"] as const;
export interface SubstringObservation { stdout: string; stderr: string; status: number; files: Record<string, string> }
export interface SubstringReference { profiles: { name: string; executable: string; sha256: string; version: string; locales: { locale: string; control: string; rows: { name: string; expected: SubstringObservation }[] }[] }[] }
export async function virtualSubstring(fixture: SubstringCase, locale: string): Promise<SubstringObservation> {
  assert.match(import.meta.resolve("../../src/shell/runtime.js"), /runtime\.ts$/u);
  const fs = createMemoryFuseFileSystem();
  for (const [name, text] of Object.entries(fixture.files ?? {})) await writeFuseFile(fs, `/${name}`, Buffer.from(text));
  const mounted = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/fixture",core:fs,readOnly:false}]);
  const shell = new Shell({ fs: mounted, cwd: "/fixture", commands: new CommandRegistry(createStandardCommands()), env: { PATH: "", LC_ALL: locale, LANG: locale, TZ: "UTC" } });
  const result = await shell.exec(`bash -c ${quote(fixture.source)} shell`);
  const files: Record<string, string> = {};
  for (const entry of (await readFuseDirectory(fs, "/")).sort((left, right) => new TextDecoder().decode(left.name).localeCompare(new TextDecoder().decode(right.name)))) if (entry.type === "file") files[new TextDecoder().decode(entry.name)] = Buffer.from(await readFuseFile(fs, `/${new TextDecoder().decode(entry.name)}`)).toString("base64");
  return { stdout: Buffer.from(result.stdoutBytes).toString("base64"), stderr: Buffer.from(result.stderrBytes).toString("base64"), status: result.exitCode, files };
}
