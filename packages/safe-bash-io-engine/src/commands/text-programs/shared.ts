import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { latin1Bytes as bytes, latin1Text } from "../../byte-encoding.js";
export { bytes };
const textEncoder = new TextEncoder();
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { Budget, ProgramError } from "safe-bash-regex-engine/text/budget";
export { Budget, ProgramError, type TextProgramOptions } from "safe-bash-regex-engine/text/budget";
import { FsError, readBytes, writeBytes, type ByteSource, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { builtInDirectContextExecutors, RESOLVED_EXIT_ONE, RESOLVED_EXIT_ZERO } from "../../internal.js";
import { inputRequirements } from "../../portable-requirements.js";
import { requiredFileInput } from "../search/requirements.js";

export function byteString(text: string): string {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) >= 0x80) return latin1Text(textEncoder.encode(text));
  }
  return text;
}
const RESOLVED_VOID_SYNC: Promise<void> = (() => {
  const p = Promise.resolve();
  (p as unknown as Record<symbol, boolean>)[Symbol.for("safe-bash.syncResolved")] = true;
  return p;
})();

export function virtualPath(context: CommandContext, path: string): string {
  if (!path) throw new FsError("ENOENT", { path });
  if (path.includes("\0")) throw new FsError("EINVAL", { path });
  return path.startsWith("/") ? path : `${context.cwd.replace(/\/$/u, "")}/${path}`;
}

export function write(context: CommandContext, text: string): Promise<void> {
  context.signal.throwIfAborted();
  const len = text.length;
  const stdoutSink = context.stdout as {
    isPipeStage?: boolean;
    writeSync?: (chunk: Uint8Array) => boolean;
    writeRangeSync?: (src: Uint8Array, len: number) => boolean;
  };
  if (!stdoutSink.isPipeStage) {
    if (len <= 256 && typeof stdoutSink.writeRangeSync === "function") {
      if (stdoutSink.writeRangeSync(bytes(text), len) !== false) {
        context.signal.throwIfAborted();
        return RESOLVED_VOID_SYNC;
      }
    } else if (typeof stdoutSink.writeSync === "function") {
      if (stdoutSink.writeSync(bytes(text)) !== false) {
        context.signal.throwIfAborted();
        return RESOLVED_VOID_SYNC;
      }
    }
  }
  return writeBytes(context.stdout, bytes(text), context.signal);
}

export function input(context: CommandContext, file = "-"): ByteSource {
  context.signal.throwIfAborted();
  if (file === "-" || file === "/dev/stdin") return readBytes(context.stdin, context.signal);
  return requiredFileInput(context, inputRequirements, "file", file, context.inputBudget?.maxBytes ?? Infinity);
}

export async function readProgram(context: CommandContext, file: string): Promise<{ text: string; release(): void }> {
  const parts: string[] = [];
  const releases: (() => void)[] = [];
  let length = 0;
  let releaseText: (() => void) | undefined;
  try {
    const handle = await openFuseFile(context.fs, virtualPath(context, file), { flag: "r", signal: context.signal });
    try {
      // Reserve the read capacity before the backend can allocate it. Decode each
      // borrowed chunk immediately, without a byte copy or whole-file buffer.
      const chunkSize = handle.attr.size > 0n ? Number(handle.attr.size < 4096n ? handle.attr.size : 4096n) : 4096;
      let position = 0n;
      while (true) {
        context.signal.throwIfAborted();
        const releaseRead = context.memoryBudget?.reserve(chunkSize);
        try {
          const chunk = await context.fs.read(handle.ino, handle.fh, position, chunkSize, { signal: context.signal });
          context.signal.throwIfAborted();
          if (!(chunk instanceof Uint8Array) || chunk.length > chunkSize) throw new FsError("EIO", { syscall: "read" });
          if (!chunk.length) break;
          // UTF-16 storage plus the retained array slot; decoding also needs its
          // numeric array and call arguments. Admit both before latin1Text.
          const releasePart = context.memoryBudget?.reserve(2 * chunk.length + 8);
          if (releasePart) releases.push(releasePart);
          const releaseScratch = context.memoryBudget?.reserve(16 * chunk.length);
          try { parts.push(latin1Text(chunk)); }
          finally { releaseScratch?.(); }
          length += chunk.length;
          position += BigInt(chunk.length);
        } finally { releaseRead?.(); }
      }
    } finally { await handle.release(); }
    context.signal.throwIfAborted();
    let text: string;
    if (parts.length === 1) {
      text = parts[0]!;
      releaseText = releases.pop();
    } else {
      // The decoded parts remain live while the final string is allocated.
      releaseText = context.memoryBudget?.reserve(2 * length);
      text = parts.join("");
    }
    return { text, release() { releaseText?.(); releaseText = undefined; } };
  } catch (error) {
    releaseText?.();
    throw error;
  } finally {
    parts.length = 0;
    for (const release of releases) release();
  }
}

export interface RecordLine { readonly text: string; readonly terminated: boolean; readonly file: string; readonly fileIndex: number }

export async function* lineRecords(context: CommandContext, files: readonly string[], budget: Budget): AsyncGenerator<RecordLine> {
  const names = files.length ? files : ["-"];
  for (let fileIndex = 0; fileIndex < names.length; fileIndex++) {
    const file = names[fileIndex]!;
    let pending = "";
    for await (const chunk of input(context, file)) {
      budget.step();
      const text = latin1Text(chunk);
      let start = 0;
      let end: number;
      while ((end = text.indexOf("\n", start)) >= 0) {
        yield { text: budget.check(pending + text.slice(start, end)), terminated: true, file, fileIndex };
        pending = ""; start = end + 1;
      }
      pending = budget.check(pending + text.slice(start));
    }
    if (pending) yield { text: pending, terminated: false, file, fileIndex };
  }
}

export interface LineRecordBatch {
  readonly text: string;
  readonly firstLinePrefix: string;
  readonly ends: ArrayLike<number>;
  readonly trailingText: string | undefined;
  readonly file: string;
  readonly fileIndex: number;
}

const EMPTY_ENDS = new Int32Array(0);

export interface CachedLatin1Batch {
  readonly byteLength: number;
  readonly b0: number;
  readonly bMid: number;
  readonly bEnd: number;
  readonly rawBuf: Uint8Array;
  readonly text: string;
  readonly ends: Int32Array;
  readonly maxLineLen: number;
  readonly lastLineStart: number;
}

export function getCachedLatin1Batch(chunk: Uint8Array): CachedLatin1Batch | undefined {
  const cLen = chunk.byteLength;
  if (cLen < 256) return undefined;
  let batchEnds = new Int32Array(4096);
  const rawBuf = new Uint8Array(chunk);
  const cText = latin1Text(rawBuf);
  let cStart = 0;
  let cEnd: number;
  let cEndsCount = 0;
  let maxLineLen = 0;
  while ((cEnd = cText.indexOf("\n", cStart)) >= 0) {
    const lLen = cEnd - cStart;
    if (lLen > maxLineLen) maxLineLen = lLen;
    if (cEndsCount === batchEnds.length) {
      const grown = new Int32Array(batchEnds.length * 2);
      grown.set(batchEnds);
      batchEnds = grown;
    }
    batchEnds[cEndsCount++] = cEnd;
    cStart = cEnd + 1;
  }
  const tailLen = cText.length - cStart;
  if (tailLen > maxLineLen) maxLineLen = tailLen;
  const ends = cEndsCount > 0 ? batchEnds.slice(0, cEndsCount) : EMPTY_ENDS;
  return {
    byteLength: cLen,
    b0: chunk[0]!,
    bMid: chunk[cLen >> 1]!,
    bEnd: chunk[cLen - 1]!,
    rawBuf,
    text: cText,
    ends,
    maxLineLen,
    lastLineStart: cStart,
  };
}

export function getCachedLatin1Text(chunk: Uint8Array): string {
  const cached = getCachedLatin1Batch(chunk);
  if (cached) return cached.text;
  return latin1Text(chunk);
}

function batchText(chunk: Uint8Array, start: number, end: number): string {
  let text = "";
  for (let offset = start; offset < end; offset += 4096) {
    text += Reflect.apply(String.fromCharCode, undefined, chunk.subarray(offset, Math.min(offset + 4096, end)));
  }
  return text;
}

export async function* lineRecordBatches(context: CommandContext, files: readonly string[], budget: Budget): AsyncGenerator<LineRecordBatch> {
  const names = files.length ? files : ["-"];
  for (let fileIndex = 0; fileIndex < names.length; fileIndex++) {
    const file = names[fileIndex]!;
    let pending = "";
    let releasePending: (() => void) | undefined;
    const iter = input(context, file)[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
      tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
    };
    let done = false;
    try {
      while (true) {
        context.signal.throwIfAborted();
        const res = iter.tryNextSync?.() ?? await iter.next();
        if (res.done) { done = true; break; }
        budget.step();
        const chunk = res.value;
        if (!chunk.length) continue;
        let start = 0;
        let count = 0;
        // Check raw boundaries before any owned copy, decoding or index allocation.
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
          if (end - start + (count === 0 ? pending.length : 0) > budget.maxBufferBytes) {
            throw new ProgramError("text buffer limit exceeded");
          }
          count++;
          start = end + 1;
        }
        const tailLength = chunk.length - start + (count === 0 ? pending.length : 0);
        if (tailLength > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");

        // Two bytes per retained code unit, exact indexes, and temporary decoding
        // strings/argument slots. The old prefix stays admitted through the yield.
        const releaseBatch = count ? context.memoryBudget?.reserve(2 * start + 4 * count) : undefined;
        let releaseNext: (() => void) | undefined;
        try {
          if (tailLength) releaseNext = context.memoryBudget?.reserve(2 * tailLength);
          const releaseScratch = context.memoryBudget?.reserve(2 * chunk.length + 8 * Math.min(4096, chunk.length));
          let text: string;
          let next: string;
          let ends: Int32Array;
          try {
            text = batchText(chunk, 0, start);
            // Decode the tail independently: a small pending line must not pin a
            // slice of the entire batch after that batch has been consumed.
            next = (count === 0 ? pending : "") + batchText(chunk, start, chunk.length);
            ends = count ? new Int32Array(count) : EMPTY_ENDS;
            for (let i = 0, end = -1; i < count; i++) ends[i] = end = text.indexOf("\n", end + 1);
          } finally {
            releaseScratch?.();
          }
          if (count) {
            yield { text, firstLinePrefix: pending, ends, trailingText: undefined, file, fileIndex };
          }
          pending = next;
          releasePending?.();
          releasePending = releaseNext;
          releaseNext = undefined;
        } finally {
          releaseNext?.();
          releaseBatch?.();
        }
      }
      context.signal.throwIfAborted();
      if (pending) {
        yield { text: "", firstLinePrefix: "", ends: EMPTY_ENDS, trailingText: pending, file, fileIndex };
        context.signal.throwIfAborted();
      }
    } finally {
      pending = "";
      releasePending?.();
      if (!done) await iter.return?.();
    }
  }
}

export function command(
  name: string,
  run: (context: CommandContext) => number | Promise<number>,
  errorExitCode: (error: unknown) => number = error => error instanceof ProgramError ? 2 : 1,
): CommandDefinition {
  async function handleCommandError(context: CommandContext, error: unknown): Promise<{ exitCode: number }> {
    context.signal.throwIfAborted();
    await writeDiagnostic(context.stderr, `${name}: ${publicDiagnosticMessage(error, context.onInternalError)}\n`, context.signal);
    return { exitCode: errorExitCode(error) };
  }
  const definition: CommandDefinition = {
    name,
    execute(context) {
      context.signal.throwIfAborted();
      try {
        const res = run(context);
        if (typeof res === "number") {
          return res === 0 ? RESOLVED_EXIT_ZERO : res === 1 ? RESOLVED_EXIT_ONE : Promise.resolve({ exitCode: res });
        }
        return res.then(
          exitCode => ({ exitCode }),
          error => handleCommandError(context, error),
        );
      } catch (error) {
        return handleCommandError(context, error);
      }
    },
  };
  builtInDirectContextExecutors.add(definition.execute);
  return definition;
}
