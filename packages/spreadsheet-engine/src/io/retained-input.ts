import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { SsconvertError, type CapabilityContext, type RangeSource } from "../contracts.js";
import { ioFailure } from "../io-errors.js";

/** A retained resource can be decoded without copying it into writable scratch.
 * The handle keeps its original object identity even if its pathname is replaced. */
export function createVfsInput(fs: FuseFileSystem) {
  return async (filename: string, context: CapabilityContext): Promise<RangeSource | undefined> => {
    const signal = context.signal;
    signal.throwIfAborted();
    const acquisition: { pending?: Promise<Awaited<ReturnType<typeof openFuseFile>>> } = {};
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
    acquisition.pending = Promise.resolve().then(() => { check(); return openFuseFile(fs, filename, { flag: "r", signal }); });
    let handle: Awaited<ReturnType<typeof openFuseFile>>;
    try { handle = await acquisition.pending; }
    catch (error) {
      check();
      throw error;
    }
    check();
    const stat = await fs.getattr(handle.ino, handle.fh, { signal });
    check();
    if (stat.type !== "file") { await close(); return undefined; }
    if (stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new SsconvertError("resource-limit", "ssconvert input exceeds the index range");
    return {
      size: Number(stat.size),
      async read(position, maximum, options = {}) {
        check();
        const operationSignal = options.signal && options.signal !== signal ? AbortSignal.any([signal, options.signal]) : signal;
        try {
          const bytes = await fs.read(handle.ino, handle.fh, BigInt(position), Math.min(maximum, 16384), { signal: operationSignal });
          check(); operationSignal.throwIfAborted();
          return bytes;
        } catch (error) { check(); operationSignal.throwIfAborted(); ioFailure(error, filename, "read"); }
      }
    };
  };
}
