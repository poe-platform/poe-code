import { createMemoryFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { createTruncateCommand, type TruncateCommandsOptions } from "./index.js";

export async function run(args: readonly string[], fs: FuseFileSystem = createMemoryFileSystem().fuse!, options: TruncateCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "truncate", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield await Promise.reject(new Error("truncate must not read stdin")); })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides,
  };
  const result = await createTruncateCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export function wrapped(fs: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(fs, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

export function withoutBlockMetadata(fs: ReturnType<typeof createMemoryFileSystem>) {
  const core = fs.fuse!;
  Object.defineProperty(fs, "fuse", { value: wrapped(core, { async getattr(...args) {
    const { ioBlockSize: ignoredIo, preferredIoBlockSize: ignoredPreferred, ...metadata } = await core.getattr(...args);
    return metadata;
  } }) });
  return fs;
}
