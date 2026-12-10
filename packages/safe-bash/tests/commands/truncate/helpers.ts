import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import type { CommandContext } from "../../../src/contracts/index.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createTruncateCommand, type TruncateCommandsOptions } from "../../../src/commands/truncate/index.js";

export async function run(args: readonly string[], fs: FuseFileSystem = createMemoryFuseFileSystem(), options: TruncateCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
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

export function wrapped(fs: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return { ...fs, ...overrides };
}

export function withoutBlockMetadata(fs: FuseFileSystem): FuseFileSystem {
  return { ...fs, async getattr(...args) {
    const { ioBlockSize: ignoredBlockSize, preferredIoBlockSize: ignoredPreferredBlockSize, ...attr } = await fs.getattr(...args);
    return attr;
  }, async lookup(...args) {
    const entry = await fs.lookup(...args);
    const { ioBlockSize: ignoredBlockSize, preferredIoBlockSize: ignoredPreferredBlockSize, ...attr } = entry.attr;
    return { ...entry, attr };
  } };
}
