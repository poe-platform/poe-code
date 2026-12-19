import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { encodeProbeText } from "./string-validation.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openFileOutput, type FileOutput } from "safe-bash-contracts/filesystem-output";
import { resolvePath } from "./input-path.js";
import { writeBytes } from "safe-bash-contracts/io";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { CommandContext } from "safe-bash-contracts/command";

async function* encodeParts(parts: Iterable<string> | AsyncIterable<string>, signal: AbortSignal, budget?: MediaBudgetTracker): AsyncGenerator<Uint8Array> {
  let high = "", steps = 0, pendingBytes = 0;
  try {
    for await (const part of parts) {
      signal.throwIfAborted();
      for (let offset = 0; offset < part.length; offset += 4096) {
        signal.throwIfAborted();
        // UTF-16 slice plus the encoder's three-byte-per-unit backing buffer.
        const bytes = (high.length + Math.min(4096, part.length - offset)) * 5;
        try {
          budget?.allocateMemory(bytes);
          let text = high + part.slice(offset, offset + 4096); high = "";
          budget?.releaseMemory(pendingBytes); pendingBytes = 0;
          const last = text.charCodeAt(text.length - 1);
          if (last >= 0xd800 && last <= 0xdbff) {
            pendingBytes = 2; budget?.allocateMemory(pendingBytes);
            high = text.at(-1)!; text = text.slice(0, -1);
          }
          if (text) yield encodeProbeText(text);
        } finally { budget?.releaseMemory(bytes); }
        if (++steps % 256 === 0) await yieldTurn(signal);
      }
    }
    if (high) {
      try { budget?.allocateMemory(5); yield encodeProbeText(high); }
      finally { budget?.releaseMemory(5); }
    }
  } finally { budget?.releaseMemory(pendingBytes); }
}

/** Preserve admission-before-publication with a bounded cache in caller backing. */
export async function writeProbeOutput(context: CommandContext, parts: Iterable<string> | AsyncIterable<string>, check: (total: number) => void, beforePublish?: () => Promise<void>, outputTarget?: string, budget?: MediaBudgetTracker): Promise<void> {
  const storage = new PagedStorage(context), start = storage.allocate(0);
  let size = 0, failed = true;
  let output: FileOutput | undefined;
  try {
    for await (const bytes of encodeParts(parts, context.signal, budget)) {
      size += bytes.length; check(size);
      await storage.append(bytes);
    }
    context.signal.throwIfAborted();
    await beforePublish?.();
    context.signal.throwIfAborted();
    check(size);
    if (outputTarget !== undefined)
      output = await openFileOutput(context, resolvePath(context.cwd, outputTarget), { flag: "w" });
    const sink = output?.sink ?? context.stdout;
    if (size === 0) await writeBytes(sink, new Uint8Array(0), context.signal);
    for (let offset = 0; offset < size; offset += 16384) {
      check(size);
      await writeBytes(sink, await storage.read(start + offset, Math.min(16384, size - offset)), context.signal);
    }
    await output?.finish();
    failed = false;
  } catch (error) {
    try { await output?.abort(error); } catch { /* Preserve the primary failure. */ }
    throw error;
  } finally {
    if (failed) { try { await storage.close(); } catch { /* Preserve the primary failure. */ } }
    else await storage.close();
  }
}
