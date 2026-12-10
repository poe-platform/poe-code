import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { type ByteSource, type CommandContext, type FuseFileSystem, toByteSource } from "../../../src/contracts/index.js";

import { createSplitCommands, type SplitCommandsOptions } from "../../../src/commands/split/index.js";

export async function run(args: readonly string[], input: string | Uint8Array | ByteSource = "", options: SplitCommandsOptions = {}, overrides: Omit<Partial<CommandContext>, "fs"> & { fs?: FuseFileSystem } = {}) {
  const fs = overrides.fs ?? createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "split", args, stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdinIsDefault: false, stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
    cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal, ...overrides, fs: fs,
  };
  const result = await createSplitCommands(options)[0]!.execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), fs };
}

export async function files(fs: FuseFileSystem, path = "/"): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const entry of (await readFuseDirectory(fs, path)).sort((left, right) => Buffer.from(left.name).toString().localeCompare(Buffer.from(right.name).toString()))) {
    if (entry.type === "file") entries[Buffer.from(entry.name).toString()] = Buffer.from(await readFuseFile(fs, `${path}/${Buffer.from(entry.name).toString()}`)).toString("hex");
  }
  return entries;
}

export function chunks(input: Uint8Array, size: number, reuse = false): ByteSource {
  return (async function* () {
    const buffer = new Uint8Array(size);
    for (let offset = 0; offset < input.length; offset += size) {
      if (reuse) {
        buffer.fill(99);
        const count = Math.min(size, input.length - offset);
        buffer.set(input.subarray(offset, offset + count));
        yield buffer.subarray(0, count);
      } else yield input.subarray(offset, offset + size);
    }
    if (reuse) buffer.fill(42);
  })();
}

export function wrapped(fs: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return { ...fs, ...overrides };
}
