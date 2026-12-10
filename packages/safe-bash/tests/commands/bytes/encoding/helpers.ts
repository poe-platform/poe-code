import { dirname, mkdirFusePath, type FuseFileHandle, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, toByteSource, type ByteSink, type ByteSource, type CommandContext } from "../../../../src/contracts/index.js";

import { createEncodingCommands } from "../../../../src/commands/bytes/encoding/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

export const allBytes = Uint8Array.from({ length: 256 }, (_, index) => index);
export const registry = new CommandRegistry(createEncodingCommands());

export async function* sliced(bytes: Uint8Array, width = 1): ByteSource {
  yield new Uint8Array();
  for (let offset = 0; offset < bytes.length; offset += width) {
    const backing = new Uint8Array(width + 10);
    const length = Math.min(width, bytes.length - offset);
    backing.set(bytes.subarray(offset, offset + length), 5);
    yield backing.subarray(5, 5 + length);
    yield new Uint8Array();
  }
}

export async function run(name: string, args: readonly string[] = [], input: string | Uint8Array | ByteSource = "", overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: name, args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    signal: new AbortController().signal, ...overrides,
  };
  const result = await registry.get(name)!.execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), bytes: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), context };
}

export async function withStream(source: ByteSource, observed?: (path: string, signal: AbortSignal | undefined) => void, path = "/input"): Promise<FuseFileSystem> {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, dirname(path), { recursive: true });
  await writeFuseFile(memory, path, new Uint8Array());
  const core = memory;
  const streams = new Map<FuseFileHandle, { iterator: AsyncIterator<Uint8Array>; pending: Uint8Array }>();
  return new Proxy(core, {
    get(target, property) {
      if (property === "openSnapshot" || property === "openReadRange") return undefined;
      if (property === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
        const handle = await target.open(...args);
        streams.set(handle, { iterator: source[Symbol.asyncIterator](), pending: new Uint8Array() });
        return handle;
      };
      if (property === "fileInfo") return async () => ({ seekable: false });
      if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
        const [, handle, , size, options] = args;
        observed?.(path, options?.signal);
        const stream = streams.get(handle)!;
        while (stream.pending.length === 0) {
          const next = await stream.iterator.next();
          if (next.done) return new Uint8Array();
          stream.pending = next.value;
        }
        const bytes = stream.pending.subarray(0, size);
        stream.pending = stream.pending.subarray(bytes.length);
        return bytes;
      };
      if (property === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        const stream = streams.get(args[1]);
        streams.delete(args[1]);
        try { await stream?.iterator.return?.(); }
        finally { await target.release(...args); }
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function countingSink(): ByteSink & { size: number; largest: number; writes: number } {
  return { size: 0, largest: 0, writes: 0, async write(chunk) {
    this.size += chunk.length; this.largest = Math.max(this.largest, chunk.length); this.writes++;
  } };
}
