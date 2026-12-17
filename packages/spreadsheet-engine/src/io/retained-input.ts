import type { BytePath } from "@poe-code/safe-fs/contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { openFuseFile, resolveFusePath, isFsError } from "@poe-code/safe-fs/runtime-core";
import { SsconvertError, type CapabilityContext, type RangeSource } from "../contracts.js";
import { ioFailure } from "../io-errors.js";

/** Keep one input revision across probing and decoding. Prefer an immutable
 * snapshot; otherwise verify the retained handle's revision around every read. */
export function createVfsInput(fs: FuseFileSystem) {
  return async (filename: string | BytePath, context: CapabilityContext): Promise<RangeSource | undefined> => {
    const signal = context.signal;
    signal.throwIfAborted();
    const acquisition: { pending?: Promise<Pick<Awaited<ReturnType<typeof openFuseFile>>, "ino" | "fh" | "release">> } = {};
    let snapshot = false;
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      const handle = await acquisition.pending?.catch(() => undefined);
      await handle?.release();
    })();
    const check = () => {
      signal.throwIfAborted();
      if (closing) throw new SsconvertError("invalid-request", "ssconvert file input is closed");
    };
    context.own(close);
    acquisition.pending = Promise.resolve().then(async () => {
      check();
      if (fs.openSnapshot) {
        const entry = await resolveFusePath(fs, filename, { signal });
        try {
          check();
          const fh = await fs.openSnapshot(entry.ino, { signal });
          snapshot = true;
          return { ino: entry.ino, fh, async release() {
            try { await fs.release(entry.ino, fh); } finally { await entry.forget(); }
          } };
        } catch (error) {
          await entry.forget();
          if (!isFsError(error, "ENOTSUP")) throw error;
          check();
        }
      }
      return openFuseFile(fs, filename, { flag: "r", signal });
    });
    let handle: Awaited<NonNullable<typeof acquisition.pending>>;
    try { handle = await acquisition.pending; }
    catch (error) {
      check();
      throw error;
    }
    check();
    const stat = await fs.getattr(handle.ino, handle.fh, { signal });
    check();
    if (stat.type !== "file" || !snapshot && stat.revision === undefined) { await close(); return undefined; }
    if (stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new SsconvertError("resource-limit", "ssconvert input exceeds the index range");
    return {
      size: Number(stat.size),
      async read(position, maximum, options = {}) {
        check();
        const operationSignal = options.signal && options.signal !== signal ? AbortSignal.any([signal, options.signal]) : signal;
        try {
          if (!snapshot) await fs.getattr(handle.ino, handle.fh, { signal: operationSignal, expected: stat.revision! });
          check(); operationSignal.throwIfAborted();
          const bytes = await fs.read(handle.ino, handle.fh, BigInt(position), Math.min(maximum, 16384), { signal: operationSignal });
          check(); operationSignal.throwIfAborted();
          if (!snapshot) await fs.getattr(handle.ino, handle.fh, { signal: operationSignal, expected: stat.revision! });
          check(); operationSignal.throwIfAborted();
          return bytes;
        } catch (error) { check(); operationSignal.throwIfAborted(); ioFailure(error, typeof filename === "string" ? filename : new TextDecoder().decode(filename.bytes()), "read"); }
      }
    };
  };
}
