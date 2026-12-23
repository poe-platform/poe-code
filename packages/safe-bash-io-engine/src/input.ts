import { openCommandFile, type CommandFileDescriptor } from "safe-bash-contracts/filesystem-descriptor";
import { pathOf } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FsError, readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";

const inputArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const inputByteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;

export function input(context: CommandContext, name = "-"): ByteSource {
  if (name === "-") {
    if (!context.signal.aborted && (context.stdin as { readonly abortSignal?: AbortSignal }).abortSignal === context.signal) {
      return context.stdin;
    }
    return readBytes(context.stdin, context.signal);
  }
  return readBytes({ [Symbol.asyncIterator]() {
    context.signal.throwIfAborted();
    let closing: Promise<void> | undefined;
    let finished = false;
    let failure: { reason: unknown } | undefined;
    let file: CommandFileDescriptor | undefined;
    let acquisition: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= Promise.resolve().then(async () => {
      finished = true;
      await acquisition?.catch(() => {});
      try { await file?.release(); }
      catch (error) {
        if (context.signal.aborted && Object.is(error, context.signal.reason)) return;
        if (!failure || !Object.is(error, failure.reason)) throw error;
      }
    });
    context.registerCleanup?.(close);
    const iterator = (async function* () {
      let offset = 0n, total = 0, bytesSinceYield = 0;
      try {
        acquisition = openCommandFile({ fs: context.fs, signal: context.signal,
          ...(context.registerCleanup === undefined ? {} : { registerCleanup(cleanup: () => void | Promise<void>) {
            context.registerCleanup!(async () => {
              try { await cleanup(); }
              catch (error) {
                if (context.signal.aborted && Object.is(error, context.signal.reason)) return;
                throw error;
              }
            });
          } }), descriptorCleanup: "caller" },
          pathOf(context, name), { flag: "r", access: "read" }).then(descriptor => { file = descriptor; });
        await acquisition;
        const hint = file!.attr.type === "file" ? file!.attr.preferredIoBlockSize : undefined;
        const chunkSize = typeof hint === "bigint" && hint > 65536n && (await file!.fileInfo())?.seekable === true
          ? Number(hint < 8388608n ? hint : 8388608n) : 65536;
        while (!finished) {
          if (bytesSinceYield >= 4 * 1024 * 1024) {
            await yieldTurn(context.signal);
            bytesSinceYield = 0;
          }
          const chunk = await file!.read(offset, chunkSize);
          if (inputArrayType.call(chunk) !== "Uint8Array") throw new FsError("EIO", { syscall: "read" });
          const length = inputByteLength.call(chunk) as number;
          if (length > chunkSize) throw new FsError("EIO", { syscall: "read" });
          if (!length) break;
          total += length;
          bytesSinceYield += length;
          context.inputBudget?.check(total);
          offset += BigInt(length);
          yield new Uint8Array(chunk);
        }
      } catch (reason) { failure = { reason }; throw reason; }
      finally { await close(); }
    })();
    return {
      async next() {
        if (finished || closing) return { done: true as const, value: undefined };
        try {
          return await iterator.next();
        } catch (reason) {
          failure = { reason };
          await close();
          throw reason;
        }
      },
      async return() { await close(); return iterator.return(undefined); },
    };
  } }, context.signal);
}

