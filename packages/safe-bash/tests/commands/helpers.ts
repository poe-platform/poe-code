import { createNodeRegexProvider } from "../../src/commands/regex-execution/client.js";
import { CommandRegistry, toByteSource, type ByteSource, type CommandContext, type CommandDefinition, type CommandHandler } from "../../src/contracts/index.js";
import type { FileSystem, FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";

let standardCommandsPromise: Promise<typeof import("../../src/commands/index.js")> | undefined;

export async function fixture(files: Record<string, string | Uint8Array> = {}): Promise<MemoryFileSystem> {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/work");
  for (const [path, contents] of Object.entries(files)) {
    const absolute = path.startsWith("/") ? path : `/work/${path}`;
    await fs.mkdir(absolute.slice(0, absolute.lastIndexOf("/")) || "/", { recursive: true });
    await fs.writeFile(absolute, typeof contents === "string" ? new TextEncoder().encode(contents) : contents);
  }
  return fs;
}

export interface RunOptions {
  readonly fs?: FileSystem | FuseFileSystem;
  readonly stdin?: string | Uint8Array | ByteSource;
  readonly env?: Record<string, string>;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly onInternalError?: CommandContext["onInternalError"];
  readonly execute?: CommandHandler;
  readonly commands?: readonly CommandDefinition[];
}

export async function run(command: string, args: readonly string[] = [], options: RunOptions = {}) {
  const fs = options.fs ?? await fixture();
  const registry = new CommandRegistry();
  if (options.commands) for (const command of options.commands) registry.register(command);
  else { const { standardCommands } = await (standardCommandsPromise ??= import("../../src/commands/index.js")); await standardCommands({ regexExecutor: createNodeRegexProvider(), ...(options.execute ? { execute: options.execute } : {}) }).setup({ commands: registry, use() {}, registerFileSystem() {} }); }
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command, args, cwd: options.cwd ?? "/work", env: options.env ?? {}, fs: "getattr" in fs ? fs : fs.fuse!,
    signal: options.signal ?? new AbortController().signal,
    ...(options.onInternalError === undefined ? {} : { onInternalError: options.onInternalError }),
    stdin: typeof options.stdin === "string" || options.stdin instanceof Uint8Array || options.stdin === undefined
      ? toByteSource(options.stdin ?? "") : options.stdin,
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  };
  const result = await registry.get(command)!.execute(context);
  const stdoutBytes = Buffer.concat(stdout);
  const stderrBytes = Buffer.concat(stderr);
  return { ...result, stdout: stdoutBytes.toString(), stderr: stderrBytes.toString(), stdoutBytes, stderrBytes, fs, context };
}

export async function* chunks(text: string | Uint8Array, width = 1): ByteSource {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  for (let offset = 0; offset < bytes.length; offset += width) yield bytes.slice(offset, offset + width);
}
