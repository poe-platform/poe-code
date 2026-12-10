import { writeFuseFile, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createInstallCommand, type InstallCommandsOptions } from "./index.js";

export async function run(args: readonly string[], fs: FuseFileSystem = createMemoryFuseFileSystem(), options: InstallCommandsOptions = {}, overrides: Partial<CommandContext> = {}, defaultProfile = true) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "install", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield await Promise.reject(new Error("install must not consume stdin")); })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides };
  const result = await createInstallCommand({ ...(defaultProfile ? { identity: { uid: 0, gid: 0 }, securityContext: { enabled: false } } : {}), ...options }).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export async function seed() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(255, 0, 128, 65, 10), { mode: 0o640 });
  await setattrFusePath(fs, "/source", { atimeNs: BigInt(1000) * 1000000n, mtimeNs: BigInt(2000) * 1000000n });
  return fs;
}
