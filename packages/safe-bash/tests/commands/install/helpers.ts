import { setattrFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import type { CommandContext } from "../../../src/contracts/index.js";

import { createInstallCommand, type InstallCommandsOptions } from "../../../src/commands/install/index.js";

export async function run(args: readonly string[], fs: FuseFileSystem = createMemoryFuseFileSystem(), options: InstallCommandsOptions = {}, overrides: Partial<CommandContext> = {}, defaultProfile = true) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "install", args, fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield await Promise.reject(new Error("install must not consume stdin")); })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides };
  const result = await createInstallCommand({ ...(defaultProfile ? { identity: { uid: 0, gid: 0 }, securityContext: { enabled: false } } : {}), ...options }).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export function wrapped(fs: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  const native = fs;
  return new Proxy(native, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

export async function seed() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(255, 0, 128, 65, 10), { mode: 0o640 });
  await setattrFusePath(fs, "/source", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  return fs;
}
