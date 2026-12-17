import { yieldTurn } from "safe-bash-contracts/yield";
import { readBytes, type CommandContext } from "safe-bash-contracts";
import type { GhLimits } from "./types.js";

/** One invocation's aggregate budget, shared by file inputs and lazy stdin. */
export function createGhInput(context: CommandContext, limits: GhLimits) {
  let inputBytes = 0;
  const files = new Set<string>();
  let failure: Error | undefined;
  const assertWithinLimits = () => {
    if (failure) throw failure;
  };
  const chargeBytes = (count: number) => {
    assertWithinLimits();
    inputBytes += count;
    if (inputBytes > limits.maxInputBytes) {
      failure = new Error("gh input byte limit exceeded");
      throw failure;
    }
  };
  const paths = new WeakMap<object, string>([[context.fs.root, ""]]);
  const fs: CommandContext["fs"] = {
    ...context.fs,
    async lookup(parent, name, options) {
      assertWithinLimits();
      const entry = await context.fs.lookup(parent, name, options);
      paths.set(entry.ino, `${paths.get(parent) ?? ""}/${Array.from(name).join(",")}`);
      return entry;
    },
    async open(ino, options) {
      assertWithinLimits();
      const key = paths.get(ino);
      if (key !== undefined && !files.has(key)) {
        if (files.size >= limits.maxFiles) {
          failure = new Error("gh file limit exceeded");
          throw failure;
        }
        files.add(key);
      }
      const fh = await context.fs.open(ino, options);
      try {
        const info = await context.fs.fileInfo?.(ino, fh, options);
        if (info?.seekable) {
          const stat = await context.fs.getattr(ino, fh, options);
          if (Number.isFinite(limits.maxInputBytes) && stat.size > BigInt(limits.maxInputBytes - inputBytes)) {
            failure = new Error("gh input byte limit exceeded");
            throw failure;
          }
        }
        return fh;
      } catch (error) {
        try { await context.fs.release(ino, fh); }
        catch (cleanup) { throw new AggregateError([error, cleanup], "Input admission and release failed"); }
        throw error;
      }
    },
    async read(ino, fh, offset, size, options) {
      assertWithinLimits();
      const remaining = limits.maxInputBytes - inputBytes;
      const bytes = await context.fs.read(ino, fh, offset, Math.min(size, remaining + 1), options);
      chargeBytes(bytes.length);
      return bytes;
    },
  };
  // Optimized reads bypass open admission and per-chunk accounting.
  for (const name of ["readChild", "readAll", "openReadRange", "openSnapshot"]) Reflect.deleteProperty(fs, name);
  let stdin: Promise<Uint8Array> | undefined;
  const readStdinBytes = () => stdin ??= (async () => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let used = 0;
    let page: Uint8Array | undefined;
    let turnBytes = 0;
    let turnChunks = 0;
    for await (const chunk of readBytes(context.stdin, context.signal)) {
      chargeBytes(chunk.length);
      if (chunk.length > 0) {
        if (!page || chunk.length > page.length - used) {
          if (page) chunks.push(page.subarray(0, used));
          page = new Uint8Array(page ? Math.max(4096, chunk.length) : chunk.length);
          used = 0;
        }
        // Own the bytes before the producer can reuse or release its buffer.
        page.set(chunk, used);
        used += chunk.length;
      }
      size += chunk.length;
      turnBytes += chunk.length;
      if (++turnChunks >= 128 || turnBytes >= 16 * 1024) {
        await yieldTurn(context.signal);
        turnBytes = 0;
        turnChunks = 0;
      }
    }
    if (page) chunks.push(page.subarray(0, used));
    if (chunks.length === 1) return chunks[0]!;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  })();
  return { fs, readStdinBytes, assertWithinLimits };
}
