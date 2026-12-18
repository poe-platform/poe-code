import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { FsError, readBytes, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { decodeFindName, findPath } from "./find-path.js";

/** Retain only the current NUL record, with admission before buffering or decoding. */
export async function* readFindRoots(context: CommandContext, file: string | Uint8Array): AsyncGenerator<string | Uint8Array> {
  const maxBytes = context.inputBudget?.maxBytes ?? Infinity;
  const source = file === "-" ? context.stdin : readFuseFileStream(context.fs, findPath(context, file), {
    signal: context.signal, chunkSize: Math.max(1, Math.min(65536, maxBytes + 1)),
  });
  let buffer = new Uint8Array(0);
  let used = 0, total = 0, records = 0;
  let releaseBuffer: (() => void) | undefined;
  try {
    for await (const chunk of readBytes(source, context.signal)) {
      context.checkBudget?.();
      total += chunk.length;
      context.inputBudget?.check(total);
      if (total > maxBytes) throw new FsError("EFBIG", { message: "input byte limit exceeded" });
      const releaseChunk = context.memoryBudget?.reserve(chunk.length);
      try {
        let start = 0;
        while (start < chunk.length) {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          const nul = chunk.indexOf(0, start);
          const end = nul < 0 ? chunk.length : nul;
          const size = used + end - start;
          if (size > buffer.length) {
            const capacity = Math.min(maxBytes, Math.max(size, buffer.length * 2, 256));
            const release = context.memoryBudget?.reserve(capacity);
            try {
              const next = new Uint8Array(capacity);
              next.set(buffer.subarray(0, used));
              buffer = next;
            } catch (error) { release?.(); throw error; }
            releaseBuffer?.();
            releaseBuffer = release;
          }
          buffer.set(chunk.subarray(start, end), used);
          used = size;
          if (nul < 0) break;
          // The byte copy and decoded string overlap; byte names must remain
          // stable when an -exec batch retains them beyond the next record.
          const releaseRecord = context.memoryBudget?.reserve(64 + used * 3);
          try { yield decodeFindName(buffer.slice(0, used)); }
          finally { releaseRecord?.(); }
          used = 0;
          start = end + 1;
          if (++records % 1024 === 0) await yieldTurn(context.signal);
        }
      } finally { releaseChunk?.(); }
      await yieldTurn(context.signal);
    }
    if (used) {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const releaseRecord = context.memoryBudget?.reserve(64 + used * 3);
      try { yield decodeFindName(buffer.slice(0, used)); }
      finally { releaseRecord?.(); }
    }
  } finally { releaseBuffer?.(); }
}
