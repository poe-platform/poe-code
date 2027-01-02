import type { FuseFileHandle, ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseFileStream, readFuseFile, statFusePath, accessFusePath, resolveFusePath } from "../contracts/filesystem.js";
import { runYieldCheckpoint, yieldTurn } from "../contracts/yield.js";
import { collectBytes, createBufferedOutput, createOutputOperation, FsError, type ByteSource, type CommandContext, type CommandDefinition } from "../contracts/index.js";
import { getCommandArguments } from "../contracts/command.js";
import { shellValueBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { latin1Text } from "../byte-encoding.js";
import { streamInput as input, streamPath as pathOf, streamDiagnostic as diagnostic, streamName } from "./stream-input.js";
import { openCommandFile } from "../contracts/filesystem-descriptor.js";
import { openFileOutput, type FileOutput } from "../contracts/filesystem-output.js";
import { outputFailure } from "../contracts/io.js";
import { assertCommandRequirements, type CommandFileSystemRequirement } from "../contracts/command-requirements.js";
import { inputRequirements } from "./portable-requirements.js";
import { followTail, parseTailFollow } from "./tail-follow.js";
import { wcDisplayWidth } from "./wc-width.js";
import { RecordBuffer } from "./record-buffer.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { compareCopyIdentity } from "./copy-identity.js";
import {
  assertInputRequirements, bufferLimit, concatenate, define, encoder,
  lines, options, output, outputRange, UsageError, value,
} from "./internal.js";

const syncResolved = Symbol.for("safe-bash.syncResolved");
function isSyncResolved(promise: unknown): boolean {
  return Boolean(promise && typeof promise === "object" && (promise as Record<symbol, unknown>)[syncResolved]);
}

let sharedTrOutBuffer = new Uint8Array(64 * 1024);
let sharedTrOutInUse = false;
interface TrCompiledConfig {
  readonly deleting: boolean;
  readonly squeezing: boolean;
  readonly mapping: Uint8Array;
  readonly removed: Uint8Array;
  readonly squeezed: Uint8Array;
}
const trConfigCache = new Map<string, TrCompiledConfig>();
let lastTrArg0: string | undefined;
let lastTrArg1: string | undefined;
let lastTrConfig: TrCompiledConfig | undefined;

function compileTrConfig(args: readonly string[]): TrCompiledConfig {
  if (args.length === 2 && args[0] === lastTrArg0 && args[1] === lastTrArg1 && lastTrConfig !== undefined) {
    return lastTrConfig;
  }
  return compileTrConfigSlow(args);
}

function compileTrConfigSlow(args: readonly string[]): TrCompiledConfig {
  const cacheKey = args.length <= 4 ? JSON.stringify(args) : undefined;
  if (cacheKey !== undefined) {
    const cached = trConfigCache.get(cacheKey);
    if (cached) return cached;
  }
  const parsed = options(args, "dscCt", { delete: "d", "squeeze-repeats": "s", complement: "c", "truncate-set1": "t" });
  const deleting = parsed.flags.has("d");
  const squeezing = parsed.flags.has("s");
  const translating = !deleting && parsed.operands.length === 2;
  if (parsed.operands.length < 1 || parsed.operands.length > 2 || !deleting && !squeezing && parsed.operands.length !== 2
    || deleting && !squeezing && parsed.operands.length !== 1 || deleting && squeezing && parsed.operands.length !== 2) throw new UsageError("invalid number of character sets");
  const firstSet = characterSet(parsed.operands[0]!, undefined, translating);
  let first = firstSet.bytes;
  let firstCaseOffsets = firstSet.caseOffsets;
  if (parsed.flags.has("c") || parsed.flags.has("C")) {
    const selected = new Set(first);
    first = Array.from({ length: 256 }, (_, offset) => offset).filter(byte => !selected.has(byte));
    firstCaseOffsets = new Set();
  }
  const secondSet = parsed.operands[1] === undefined ? { bytes: [] as number[], caseOffsets: new Set<number>(), endsWithClass: false } : characterSet(parsed.operands[1], translating ? first.length : undefined, translating);
  const second = secondSet.bytes;
  if (translating) {
    if (!parsed.flags.has("t") && secondSet.endsWithClass && first.length > second.length) {
      throw new PublicDiagnostic("when translating with string1 longer than string2, the latter string must not end with a character class");
    }
    for (const offset of secondSet.caseOffsets) {
      if (!firstCaseOffsets.has(offset)) throw new PublicDiagnostic("misaligned [:upper:] and/or [:lower:] construct");
    }
  }
  if (translating && parsed.flags.has("t")) first = first.slice(0, second.length);
  if (translating && !second.length && !parsed.flags.has("t")) throw new UsageError("second character set must not be empty");
  const mapping = new Uint8Array(256);
  for (let offset = 0; offset < 256; offset++) mapping[offset] = offset;
  if (translating) first.forEach((byte, index) => { mapping[byte] = second[Math.min(index, second.length - 1)]!; });
  const removed = new Uint8Array(256);
  if (deleting) for (const byte of first) removed[byte] = 1;
  const squeezed = new Uint8Array(256);
  if (squeezing) for (const byte of (parsed.operands.length === 2 ? second : first)) squeezed[byte] = 1;
  const config: TrCompiledConfig = { deleting, squeezing, mapping, removed, squeezed };
  if (cacheKey !== undefined) {
    if (trConfigCache.size >= 32) trConfigCache.clear();
    trConfigCache.set(cacheKey, config);
  }
  if (args.length === 2) {
    lastTrArg0 = args[0];
    lastTrArg1 = args[1];
    lastTrConfig = config;
  }
  return config;
}

const inspectedInputRequirements: readonly CommandFileSystemRequirement[] = inputRequirements.map(mode => mode.id === "file" ? { ...mode, operations: [...mode.operations, "getattr", "access"] } : mode);
const countRequirements: readonly CommandFileSystemRequirement[] = [
  ...inputRequirements,
  { id: "width", description: "Inspect file sizes for column widths", operations: ["getattr"] },
];
const teeRequirements: readonly CommandFileSystemRequirement[] = [
  { id: "stdout", description: "Copy standard input to standard output", operations: [] },
  { id: "overwrite", description: "Write output files", operations: [], anyOf: [["create","write","release"],["write","append"]], mutates: true },
  { id: "append", description: "Append to output files", operations: [], anyOf: [["create","append","release"],["append"]], mutates: true },
];
const streamRequirements: Readonly<Record<string, readonly CommandFileSystemRequirement[]>> = {
  cat: inputRequirements, head: inspectedInputRequirements, tail: inspectedInputRequirements,
  wc: countRequirements, tee: teeRequirements, tr: [],
};

async function* combinedInput(context: CommandContext, names: readonly ShellValue[], state: { exitCode: number }, checkInput: (name: ShellValue) => Promise<void>): ByteSource {
  for (const name of names.length ? names : ["-"]) {
    try { await checkInput(name); yield* input(context, name); }
    catch (error) { await diagnostic(context, error, name); state.exitCode = 1; }
  }
}

async function prefix(context: CommandContext, source: ByteSource, count: number, bytes: boolean, skip: boolean, delimiter: number, sharedInput = false): Promise<void> {
  let remaining = count;
  let chunks = 0;
  if (!remaining && !skip) return;
  // Bounded cursor reads leave the unused suffix available to the next command.
  const cursor = sharedInput && !skip ? context.stdinInput : undefined;
  if (cursor?.readAvailable) {
    while (remaining > 0) {
      const step = await cursor.readAvailable(bytes ? Math.min(remaining, 64 * 1024) : 64 * 1024, context.signal, bytes ? undefined : delimiter, bytes ? 1 : remaining);
      if (step.done) break;
      if (++chunks % 64 === 0) await yieldTurn(context.signal);
      const chunk = step.value;
      if (bytes) remaining -= chunk.length;
      else {
        for (let offset = chunk.indexOf(delimiter); offset !== -1; offset = chunk.indexOf(delimiter, offset + 1)) remaining--;
      }
      if (chunk.length) await output(context, chunk);
    }
    return;
  }
  const iter = source[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
    tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
    syncReturn?: () => void;
  };
  const canTrySync = typeof iter.tryNextSync === "function";
  const syncSink = !(context.stdout as { isPipeStage?: boolean }).isPipeStage
    ? (context.stdout as { writeSync?: (chunk: Uint8Array) => boolean })
    : undefined;
  const canWriteSync = typeof syncSink?.writeSync === "function";
  let done = false;
  try {
    while (true) {
      let step = canTrySync ? iter.tryNextSync!() : undefined;
      if (step === undefined) step = await iter.next();
      if (step.done) { done = true; break; }
      if (++chunks % 64 === 0) await yieldTurn(context.signal);
      const chunk = step.value;
      context.signal.throwIfAborted();
      let offset = 0;
      if (remaining) {
        if (bytes) { offset = Math.min(chunk.length, remaining); remaining -= offset; }
        else {
          while (remaining > 0) { const nl = chunk.indexOf(delimiter, offset); if (nl === -1) { offset = chunk.length; break; } remaining--; offset = nl + 1; }
        }
      }
      if (skip) {
        if (!remaining && offset < chunk.length) {
          const slice = chunk.subarray(offset);
          if (!canWriteSync || syncSink!.writeSync!(slice) === false) {
            const p = output(context, slice);
            if (!isSyncResolved(p)) await p;
          }
        }
      } else {
        if (offset) {
          const slice = chunk.subarray(0, offset);
          if (!canWriteSync || syncSink!.writeSync!(slice) === false) {
            const p = output(context, slice);
            if (!isSyncResolved(p)) await p;
          }
        }
        if (!remaining) return;
      }
    }
  } finally {
    if (!done) {
      if (typeof iter.syncReturn === "function") iter.syncReturn();
      else await iter.return?.();
    }
  }
}

async function seekTail(context: CommandContext, name: ShellValue, count: number, bytes: boolean, delimiter: number): Promise<boolean> {
  const fs = context.fs;
  if (!fs.openSnapshot || !fs.fileInfo) return false;
  let entry: ResolvedFusePath | undefined;
  let handle: FuseFileHandle | undefined;
  let closing: Promise<void> | undefined;
  let accepting = true;
  const check = () => {
    context.signal.throwIfAborted();
    if (!accepting) throw new FsError("EBADF");
  };
  const close = (): Promise<void> => {
    accepting = false;
    return closing ??= Promise.resolve().then(async () => {
      await work?.catch(() => {});
      try { if (handle !== undefined) await fs.release(entry!.ino, handle); }
      finally { await entry?.forget(); }
    });
  };
  context.registerCleanup?.(close);
  const work = Promise.resolve().then(async () => {
    check();
    const controls = { signal: context.signal };
    entry = await resolveFusePath(fs, pathOf(context, name), controls);
    check();
    if (entry.attr.type !== "file") return false;
    try { handle = await fs.openSnapshot!(entry.ino, controls); }
    catch (error) {
      check();
      if (error instanceof FsError && error.code === "ENOTSUP") return false;
      throw error;
    }
    check();
    let info;
    try { info = await fs.fileInfo!(entry.ino, handle, controls); }
    catch (error) {
      check();
      if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
    }
    check();
    if (info?.seekable !== true) return false;
    const attr = await fs.getattr(entry.ino, handle, controls);
    check();
    if (attr.type !== "file" || attr.size < 0n) return false;
    let total = 0, sinceYield = 0;
    const read = async (position: bigint, length: number): Promise<Uint8Array> => {
      check();
      if (sinceYield >= 4 * 1024 * 1024) { await yieldTurn(context.signal); sinceYield = 0; check(); }
      const chunk = await fs.read(entry!.ino, handle!, position, length, controls);
      check();
      if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > length) throw new FsError("EIO");
      total += chunk.length;
      sinceYield += chunk.length;
      context.inputBudget?.check(total);
      return chunk;
    };
    let start = attr.size;
    if (count && bytes) start = attr.size > BigInt(count) ? attr.size - BigInt(count) : 0n;
    else if (count) {
      let remaining = count;
      search: while (start > 0n) {
        const length = Number(start < 65536n ? start : 65536n);
        start -= BigInt(length);
        // A positioned read may be short. Fill one bounded block before scanning
        // it backwards, copying provider-owned bytes before the next read.
        const block = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          const chunk = await read(start + BigInt(filled), length - filled);
          block.set(chunk, filled);
          filled += chunk.length;
        }
        for (let index = length - 1; index >= 0; index--) {
          if (block[index] !== delimiter || start + BigInt(index) === attr.size - 1n) continue;
          if (--remaining === 0) { start += BigInt(index + 1); break search; }
        }
      }
    }
    while (start < attr.size) {
      const chunk = await read(start, Number(attr.size - start < 65536n ? attr.size - start : 65536n));
      await output(context, new Uint8Array(chunk));
      start += BigInt(chunk.length);
    }
    return true;
  });
  let failure: { reason: unknown } | undefined;
  let handled = false;
  try { handled = await work; }
  catch (reason) { failure = { reason }; }
  try { await close(); }
  catch (reason) { failure ??= { reason }; }
  if (failure) throw failure.reason;
  return handled;
}

async function suffix(context: CommandContext, source: ByteSource, count: number, bytes: boolean, omit: boolean, delimiter: number): Promise<void> {
  let chunks = 0;
  if (!bytes) {
    const buffered = createBufferedOutput(context.stdout, context.signal);
    try {
    const delimiterByte = Uint8Array.of(delimiter);
    let pendingLines: ({ bytes: Uint8Array; terminated: boolean } | undefined)[] = [];
    let start = 0;
    let size = 0;
    const pending = new RecordBuffer(bufferLimit);
    const pushLine = (lineBytes: Uint8Array, terminated: boolean): void | Promise<void> => {
      const lineLength = lineBytes.length + (terminated ? 1 : 0);
      pendingLines.push({ bytes: lineBytes, terminated });
      size += lineLength;
      if (!omit) {
        while (pendingLines.length - start > count) {
          const first = pendingLines[start]!;
          pendingLines[start++] = undefined;
          size -= first.bytes.length + (first.terminated ? 1 : 0);
        }
        if (size > bufferLimit) throw new FsError("EFBIG", { message: "tail buffer limit exceeded" });
        if (start > 1024) { pendingLines = pendingLines.slice(start); start = 0; }
        return;
      }
      return (async () => {
        while (pendingLines.length - start > count) {
          const first = pendingLines[start]!;
          pendingLines[start++] = undefined;
          size -= first.bytes.length + (first.terminated ? 1 : 0);
          await buffered.write(first.terminated ? concatenate([first.bytes, delimiterByte]) : first.bytes);
        }
        if (size > bufferLimit) throw new FsError("EFBIG", { message: "tail buffer limit exceeded" });
        if (start > 1024) { pendingLines = pendingLines.slice(start); start = 0; }
      })();
    };
    try {
      for await (const chunk of source) {
        if (++chunks % 64 === 0) await yieldTurn(context.signal);
        context.signal.throwIfAborted();
        let lineStart = 0;
        for (let offset = chunk.indexOf(delimiter); offset !== -1; offset = chunk.indexOf(delimiter, lineStart)) {
          const pl = pushLine(pending.finish(undefined, chunk, lineStart, offset), true);
          if (pl) await pl;
          lineStart = offset + 1;
        }
        if (lineStart < chunk.length) pending.append(chunk, lineStart);
        if (omit) await buffered.flush();
      }
      if (pending.size) {
        context.signal.throwIfAborted();
        const pl = pushLine(pending.finish(), false);
        if (pl) await pl;
      }
    } finally {
      pending.clear();
    }
    if (!omit) {
      const batch = new Uint8Array(16384);
      let batchUsed = 0;
      for (let index = start; index < pendingLines.length; index++) {
        const line = pendingLines[index]!;
        const needed = line.bytes.length + (line.terminated ? 1 : 0);
        if (needed > batch.length) {
          if (batchUsed > 0) {
            await outputRange(context, batch, batchUsed);
            batchUsed = 0;
          }
          await output(context, line.terminated ? concatenate([line.bytes, delimiterByte]) : line.bytes);
          continue;
        }
        if (batchUsed + needed > batch.length) {
          await outputRange(context, batch, batchUsed);
          batchUsed = 0;
        }
        batch.set(line.bytes, batchUsed);
        batchUsed += line.bytes.length;
        if (line.terminated) batch[batchUsed++] = delimiter;
      }
      if (batchUsed > 0) {
        await outputRange(context, batch, batchUsed);
      }
    }
    return;
    } finally { if (!context.signal.aborted) await buffered.flush(); }
  }
  let pending: Uint8Array[] = [];
  let start = 0;
  let size = 0;
  const records: ByteSource = bytes ? source : (async function* () {
    for await (const line of lines(source, delimiter)) yield line.terminated ? concatenate([line.bytes, Uint8Array.of(delimiter)]) : line.bytes;
  })();
  for await (let chunk of records) {
    if (++chunks % 64 === 0) await yieldTurn(context.signal);
    context.signal.throwIfAborted();
    if (bytes && !chunk.length) continue;
    if (bytes && !omit && count > 0 && chunk.length > count) chunk = chunk.subarray(chunk.length - count);
    pending.push(new Uint8Array(chunk));
    size += chunk.length;
    if (bytes) {
      let excess = Math.max(0, size - count);
      while (excess && start < pending.length) {
        const first = pending[start]!;
        const consume = Math.min(excess, first.length);
        if (omit) await output(context, first.subarray(0, consume));
        if (consume === first.length) delete pending[start++];
        else {
          const remaining = first.subarray(consume);
          pending[start] = remaining.length * 2 <= first.buffer.byteLength ? new Uint8Array(remaining) : remaining;
        }
        size -= consume; excess -= consume;
      }
    } else while (pending.length - start > count) {
      const first = pending[start++]!;
      size -= first.length;
      if (omit) await output(context, first);
    }
    if (size > bufferLimit) throw new FsError("EFBIG", { message: "tail buffer limit exceeded" });
    if (start > 1024) { pending = pending.slice(start); start = 0; }
  }
  if (!omit) for (const chunk of pending.slice(start)) await output(context, chunk);
}

function wcUtf8(consume: (point: number | undefined) => void) {
  let remaining = 0;
  let lead = 0;
  let point = 0;
  let first = false;
  return {
    write(bytes: Uint8Array): void {
      for (const byte of bytes) {
        if (remaining) {
          const continuation = byte >= 0x80 && byte <= 0xbf
            && (!first || (lead !== 0xe0 || byte >= 0xa0) && (lead !== 0xed || byte <= 0x9f)
              && (lead !== 0xf0 || byte >= 0x90) && (lead !== 0xf4 || byte <= 0x8f));
          if (continuation) {
            point = point * 64 + (byte & 0x3f);
            first = false;
            if (--remaining === 0) consume(point);
            continue;
          }
          consume(undefined);
          remaining = 0;
        }
        if (byte < 0x80) consume(byte);
        else if (byte >= 0xc2 && byte <= 0xf4) {
          lead = byte;
          remaining = byte < 0xe0 ? 1 : byte < 0xf0 ? 2 : 3;
          point = byte & (remaining === 1 ? 0x1f : remaining === 2 ? 0x0f : 0x07);
          first = true;
        } else consume(undefined);
      }
    },
    hasRemaining(): boolean { return remaining > 0; },
    finish(): void { if (remaining) consume(undefined); remaining = 0; },
  };
}

function wcSpace(point: number, posix: boolean): boolean {
  return point === 32 || point >= 9 && point <= 13 || point === 0x1680
    || point >= 0x2000 && point <= 0x200a && point !== 0x2007 || point === 0x2028 || point === 0x2029
    || point === 0x205f || point === 0x3000
    || !posix && (point === 0xa0 || point === 0x2007 || point === 0x202f || point === 0x2060);
}

function headTailArguments(name: "head" | "tail", arguments_: readonly ShellValue[]): ShellValue[] {
  const args: ShellValue[] = [];
  let ended = false;
  for (let index = 0; index < arguments_.length; index++) {
    const argumentValue = arguments_[index]!;
    const argument = shellValueText(argumentValue);
    if (argument === "--") ended = true;
    let offset = 1;
    while (offset < argument.length && argument[offset]! >= "0" && argument[offset]! <= "9") offset++;
    if (!ended && (argument[0] === "-" || name === "tail" && index === 0 && argument[0] === "+") && offset > 1) {
      const remainder = argument.slice(offset);
      let unitFlag = "-n";
      let unitSuffix = "";
      let rest = remainder;
      if (rest[0] === "c") { unitFlag = "-c"; rest = rest.slice(1); }
      else if (rest[0] === "b") { unitFlag = "-c"; unitSuffix = "b"; rest = rest.slice(1); }
      else if (rest[0] === "k") { unitFlag = "-c"; unitSuffix = "K"; rest = rest.slice(1); }
      else if (rest[0] === "m") { unitFlag = "-c"; unitSuffix = "M"; rest = rest.slice(1); }
      else if (rest[0] === "l") { unitFlag = "-n"; rest = rest.slice(1); }
      const allowedFlags = name === "tail" ? "qvzfF" : "qvz";
      if (Array.from(rest).every(ch => allowedFlags.includes(ch))) {
        args.push(unitFlag, `${argument[0] === "+" ? "+" : ""}${argument.slice(1, offset)}${unitSuffix}`);
        for (const ch of rest) args.push(`-${ch}`);
        continue;
      }
    }
    args.push(argumentValue);
    // Keep option values intact, especially modern negative counts.
    if (!ended && (argument.length > 2 && ["--lines", "--bytes", "--max-idle", "--sleep-interval", "--max-unchanged-stats"].some(option => option.startsWith(argument))
      || argument.startsWith("-") && !argument.startsWith("--") && (argument.endsWith("n") || argument.endsWith("c") || argument.endsWith("s")))) {
      if (arguments_[index + 1] !== undefined) args.push(arguments_[++index]!);
    }
  }
  return args;
}

function headTailCount(amount: string): number {
  const text = amount.startsWith("+") || amount.startsWith("-") ? amount.slice(1) : amount;
  let offset = 0;
  while (offset < text.length && text[offset]! >= "0" && text[offset]! <= "9") offset++;
  const suffix = text.slice(offset);
  let multiplier = 1n;
  if (suffix === "b") multiplier = 512n;
  else if (suffix) {
    const power = "KMGTPEZYRQ".indexOf(suffix[0] === "k" ? "K" : suffix[0]!) + 1;
    const ending = suffix.slice(1);
    if (!power || !["", "B", "iB"].includes(ending)) throw new UsageError(`invalid number '${amount}'`);
    multiplier = (ending === "B" ? 1000n : 1024n) ** BigInt(power);
  }
  if (!offset && !suffix) throw new UsageError(`invalid number '${amount}'`);
  const count = (offset ? BigInt(text.slice(0, offset)) : 1n) * multiplier;
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(count);
}

async function executeHeadTailSlow(
  name: "head" | "tail",
  maxTailFollowHandles: number,
  context: CommandContext,
): Promise<{ exitCode: number }> {
    const args = headTailArguments(name, getCommandArguments(context).values);
    const follow = name === "tail" ? parseTailFollow(args) : undefined;
    let lastMode = "n" as "n" | "c";
    let lastHeader: "q" | "v" | undefined;
    const values = follow?.args ?? args;
    const names: ShellValue[] = [];
    const parsed = options(values.map(shellValueText), "n:c:qvz", { lines: "n", bytes: "c", quiet: "q", silent: "q", verbose: "v", "zero-terminated": "z" }, false, index => names.push(values[index]!), undefined, key => {
      if (key === "n" || key === "c") lastMode = key;
      if (key === "q" || key === "v") lastHeader = key;
    });
    const bytes = lastMode === "c";
    const delimiter = parsed.flags.has("z") ? 0 : 10;
    const amount = value(parsed, bytes ? "c" : "n") ?? "10";
    const positive = amount.startsWith("+");
    const negative = amount.startsWith("-");
    const count = headTailCount(amount);
    if (!names.length) names.push("-");
    const showHeaders = lastHeader === "v" || lastHeader !== "q" && names.length > 1;
    if (follow?.mode) return followTail(context, {
      names, mode: follow.mode, idleMs: follow.idleMs, count, bytes, positive,
      retry: follow.retry, sleepMs: follow.sleepMs, maxUnchangedStats: follow.maxUnchangedStats,
      headers: showHeaders,
    }, maxTailFollowHandles, (target, source) => positive
      ? prefix(target, source, Math.max(0, count - 1), bytes, true, delimiter)
      : suffix(target, source, count, bytes, false, delimiter));
    if (name === "tail" && !positive && count === 0) return { exitCode: 0 };
    assertInputRequirements(context, names.map(shellValueText));
    assertCommandRequirements(context, inspectedInputRequirements, [names.some(name => shellValueText(name) !== "-") ? "file" : "stdin"]);
    let exitCode = 0;
    let headerWritten = false;
    for (const file of names) {
      try {
        let directoryPath: string | undefined;
        if (shellValueText(file) !== "-") {
          const path = pathOf(context, file);
          assertCommandRequirements(context, inspectedInputRequirements, ["file"]);
          if ((await statFusePath(context.fs, path, { signal: context.signal })).type === "directory") directoryPath = shellValueText(file);
          await accessFusePath(context.fs, path, 4, { signal: context.signal });
        }
        if (showHeaders) {
          await output(context, concatenate([encoder.encode(`${headerWritten ? "\n" : ""}==> `), shellValueBytes(shellValueText(file) === "-" ? "standard input" : file), encoder.encode(" <==\n")]));
          headerWritten = true;
        }
        if (name === "head" && !negative && count === 0) continue;
        if (directoryPath !== undefined) {
          await diagnostic(context, new FsError("EISDIR", { path: directoryPath }), file);
          exitCode = 1;
          // GNU tail's dump_remainder read failures are fatal; skipping lines
          // and collecting a line suffix report the error and continue.
          if (name === "tail" && (bytes || positive && count <= 1)) break;
          continue;
        }
        if (name === "head" && !negative) {
          const native = shellValueText(file) === "-" || !bytes ? undefined : context.fs;
          const source = native ? (async function* () {
            let total = 0;
            for await (const chunk of readFuseFileStream(native, pathOf(context, file), { signal: context.signal, endExclusive: count })) {
              total += chunk.length;
              context.inputBudget?.check(total);
              yield chunk;
            }
          })() : input(context, file);
          await prefix(context, source, count, bytes, false, delimiter, shellValueText(file) === "-");
        }
        else if (name === "tail" && positive) await prefix(context, input(context, file), Math.max(0, count - 1), bytes, true, delimiter);
        else if (name !== "tail" || shellValueText(file) === "-" || !await seekTail(context, file, count, bytes, delimiter)) {
          await suffix(context, input(context, file), count, bytes, name === "head", delimiter);
        }
      } catch (error) { await diagnostic(context, error, file); exitCode = 1; }
    }
    return { exitCode };
}

function headTail(name: "head" | "tail", maxTailFollowHandles = Infinity): CommandDefinition {
  return define(name, context => executeHeadTailSlow(name, maxTailFollowHandles, context));
}

const TR_CHARACTER_CLASSES: Readonly<Record<string, number[]>> = (() => {
  const lower = Array.from({ length: 26 }, (_, offset) => 97 + offset);
  const upper = Array.from({ length: 26 }, (_, offset) => 65 + offset);
  const digit = Array.from({ length: 10 }, (_, offset) => 48 + offset);
  const space = [9, 10, 11, 12, 13, 32];
  const blank = [9, 32];
  const cntrl = [...Array.from({ length: 32 }, (_, offset) => offset), 127];
  const graph = Array.from({ length: 94 }, (_, offset) => 33 + offset);
  const print = Array.from({ length: 95 }, (_, offset) => 32 + offset);
  const alpha = [...upper, ...lower];
  const alnum = [...digit, ...alpha];
  const xdigit = [...digit, ...upper.slice(0, 6), ...lower.slice(0, 6)];
  const punct = graph.filter(byte => !alnum.includes(byte));
  return { lower, upper, digit, space, blank, cntrl, graph, print, alpha, alnum, xdigit, punct };
})();
const TR_CONTROLS: Readonly<Record<string, number>> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, "\\": 92 };

function characterSet(specification: string, repeatLength?: number, translating = false): { bytes: number[]; caseOffsets: Set<number>; endsWithClass: boolean } {
  const classes = TR_CHARACTER_CLASSES;
  const tokens: { bytes: number[]; literal: boolean; repeat?: number; className?: string }[] = [];
  const readCharacter = (offset: number) => {
    if (specification[offset] === "\\") {
      const start = offset + 1;
      if (start === specification.length) return { bytes: [92], end: start, literal: false };
      const next = specification[start]!;
      let end = start;
      while (end < specification.length && end - start < 3 && "01234567".includes(specification[end]!)) end++;
      if (end > start) {
        if (end - start === 3 && specification[start]! >= "4") end--;
        return { bytes: [Number.parseInt(specification.slice(start, end), 8)], end, literal: false };
      }
      // tr quotes unknown escapes; echo's stop-output escape has no meaning here.
      const controls = TR_CONTROLS;
      return { bytes: [controls[next] ?? specification.charCodeAt(start)], end: start + 1, literal: false };
    }
    return { bytes: [specification.charCodeAt(offset)], end: offset + 1, literal: specification[offset] === "-" };
  };
  for (let offset = 0; offset < specification.length;) {
    const classEnd = specification.startsWith("[:", offset) ? specification.indexOf(":]", offset + 2) : -1;
    if (classEnd !== -1 && specification.indexOf("]", offset + 2) === classEnd + 1) {
      const name = specification.slice(offset + 2, classEnd);
      const bytes = Object.hasOwn(classes, name) ? classes[name] : undefined;
      if (!bytes) throw new UsageError(`unknown character class '${name}'`);
      if (translating && repeatLength !== undefined && name !== "upper" && name !== "lower") {
        throw new PublicDiagnostic("when translating, the only character classes that may appear in string2 are 'upper' and 'lower'");
      }
      tokens.push({ bytes, literal: false, className: name }); offset = classEnd + 2; continue;
    }
    if (specification[offset] === "[" && offset + 1 < specification.length) {
      const equivalent = specification[offset + 1] === "=";
      const characterOffset = offset + 1;
      if (characterOffset < specification.length) {
        const character = readCharacter(characterOffset);
        if (equivalent && offset + 2 < specification.length) {
          const member = readCharacter(offset + 2);
          if (specification.startsWith("=]", member.end)) {
            if (member.bytes.length !== 1) throw new UsageError("equivalence expression requires one byte");
            tokens.push({ bytes: member.bytes, literal: false }); offset = member.end + 2; continue;
          }
        }
        if (specification[character.end] === "*") {
          const end = specification.indexOf("]", character.end + 1);
          if (end !== -1) {
            const count = specification.slice(character.end + 1, end);
            const digits = count.startsWith("0") ? "01234567" : "0123456789";
            if (character.bytes.length !== 1 || ![...count].every(digit => digits.includes(digit))) throw new UsageError("invalid repeat expression");
            const parsedRepeat = count ? Number.parseInt(count, count.startsWith("0") ? 8 : 10) : 0;
            if (parsedRepeat === 0 && repeatLength === undefined) throw new UsageError("the [c*] construct may appear in string2 only when translating");
            // Only positions used by translation matter; retain the byte for squeezing.
            const repeat = parsedRepeat ? Math.min(parsedRepeat, repeatLength === undefined ? 65536 : Math.max(1, repeatLength)) : 0;
            tokens.push({ bytes: character.bytes, literal: false, repeat }); offset = end + 1; continue;
          }
        }
      }
    }
    const character = readCharacter(offset);
    tokens.push(character); offset = character.end;
  }
  const expanded: { bytes: number[]; repeat?: number; className?: string }[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const current = tokens[index]!;
    if (current.repeat === undefined && current.bytes.length === 1 && tokens[index + 1]?.literal && tokens[index + 2]?.repeat === undefined && tokens[index + 2]?.bytes.length === 1) {
      const first = current.bytes[0]!;
      const last = tokens[index + 2]!.bytes[0]!;
      if (last < first) throw new UsageError("range endpoints are in reverse order");
      expanded.push({ bytes: Array.from({ length: last - first + 1 }, (_, offset) => first + offset) });
      index += 2;
    } else expanded.push(current);
  }
  const fills = expanded.filter(token => token.repeat === 0);
  if (fills.length > 1) throw new UsageError("only one indefinite repeat expression is allowed");
  const length = expanded.reduce((length, token) => length + (token.repeat ?? token.bytes.length), 0);
  const result: number[] = [];
  const caseOffsets = new Set<number>();
  for (const token of expanded) {
    if (token.className === "upper" || token.className === "lower") caseOffsets.add(result.length);
    if (token.repeat === undefined) result.push(...token.bytes);
    // Deletion and squeezing without translation only need membership.
    else if (!translating) result.push(token.bytes[0]!);
    else for (let index = 0; index < (token.repeat || Math.max(0, (repeatLength ?? 0) - length)); index++) result.push(token.bytes[0]!);
  }
  const endsWithClass = expanded.length > 0 && expanded.at(-1)!.className !== undefined;
  return { bytes: result, caseOffsets, endsWithClass };
}

export function streamCommands(maxTeeTargets = Infinity, maxTailFollowHandles = Infinity): CommandDefinition[] {
  if (maxTeeTargets !== Infinity && (!Number.isSafeInteger(maxTeeTargets) || maxTeeTargets < 0)) {
    throw new RangeError("maxTeeTargets must be a nonnegative safe integer or Infinity");
  }
  if (maxTailFollowHandles !== Infinity && (!Number.isSafeInteger(maxTailFollowHandles) || maxTailFollowHandles < 0)) {
    throw new RangeError("maxTailFollowHandles must be a nonnegative safe integer or Infinity");
  }
  return [
    define("cat", executeCatGeneral),
    headTail("head"), headTail("tail", maxTailFollowHandles),
    define("wc", executeWcSlow),
    define("tee", async context => {
      const args: string[] = [];
      let ended = false;
      for (const argument of context.args) {
        if (argument === "--") ended = true;
        if (!ended && argument === "--output-error") args.push("--output-error=warn-nopipe");
        else if (!ended && argument.startsWith("-") && !argument.startsWith("--") && argument.includes("p")) {
          for (const flag of argument.slice(1)) args.push(flag === "p" ? "--output-error=warn-nopipe" : `-${flag}`);
        } else args.push(argument);
      }
      const parsed = options(args, "ai", { append: "a", "ignore-interrupts": "i", "output-error": "output-error:" });
      const errorMode = value(parsed, "output-error");
      for (const mode of parsed.values.get("output-error") ?? []) {
        if (!["warn", "warn-nopipe", "exit", "exit-nopipe"].includes(mode)) {
          throw new UsageError(`invalid argument '${mode}' for '--output-error'`);
        }
      }
      // Virtual commands have no process SIGINT handler; host cancellation remains authoritative.
      const exitOnError = errorMode === "exit" || errorMode === "exit-nopipe";
      if (parsed.operands.length > maxTeeTargets) {
        throw new UsageError(`too many tee targets (limit ${maxTeeTargets})`);
      }
      const targets = new Set<FileOutput>();
      // A closed stdout retires only this output; healthy files may still need input.
      const stdout = createOutputOperation(context, context.stdout);
      let stdoutActive = true;
      let exitCode = 0;
      try {
        for (const operand of parsed.operands) {
          try {
            const path = pathOf(context, operand);
            assertCommandRequirements(context, teeRequirements, [parsed.flags.has("a") ? "append" : "overwrite"]);
            targets.add(await openFileOutput(context, path, {flag:parsed.flags.has("a") ? "a" : "w"}));
          }
          catch (error) {
            context.signal.throwIfAborted();
            await diagnostic(context, error, operand);
            exitCode = 1;
            if (exitOnError) return { exitCode };
          }
        }
        let chunks = 0;
        for await (const chunk of input(context)) {
          if (++chunks % 64 === 0) await yieldTurn(context.signal);
          if (stdoutActive) {
            try { await stdout.output.write(chunk); }
            catch (error) {
              context.signal.throwIfAborted();
              stdoutActive = false;
              const brokenPipe = error instanceof FsError && error.code === "EPIPE";
              if (brokenPipe && errorMode === undefined) throw error;
              if (!brokenPipe || errorMode === "warn" || errorMode === "exit") {
                await diagnostic(context, error, "standard output");
                exitCode = 1;
                if (exitOnError) return { exitCode };
              }
            }
          }
          for (const target of targets) {
            try { await target.sink.write(chunk); }
            catch (error) {
              context.signal.throwIfAborted();
              await target.abort(error);
              targets.delete(target);
              const brokenPipe = error instanceof FsError && error.code === "EPIPE";
              if (brokenPipe && errorMode === undefined) throw error;
              if (!brokenPipe || errorMode === "warn" || errorMode === "exit") {
                await diagnostic(context, error);
                exitCode = 1;
                if (exitOnError) return { exitCode };
              }
            }
          }
          if (!stdoutActive && targets.size === 0) break;
        }
        for (const target of targets) {
          try { await target.finish(); }
          catch (error) {
            context.signal.throwIfAborted();
            await diagnostic(context, error);
            exitCode = 1;
          }
          targets.delete(target);
        }
        return { exitCode };
      } catch (error) {
        await context.stdout[outputFailure]?.(error);
        throw error;
      } finally {
        await Promise.allSettled([...targets].map(target => target.abort(context.signal.aborted ? context.signal.reason : new FsError("ECANCELED"))));
        await stdout.close();
      }
    }),
    define("tr", context => {
      runYieldCheckpoint(context.signal);
      const args = getCommandArguments(context);
      // Keep one code unit per byte through option/set parsing and cache lookup.
      const { deleting, squeezing, mapping, removed, squeezed } = compileTrConfig(args.values.map((_, index) => latin1Text(args.bytes(index)!)));
      const iter = input(context)[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
        tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
        syncReturn?: () => void;
      };
      return executeTrAsync(context, iter, deleting, squeezing, mapping, removed, squeezed, -1, false);
    }),
  ].map(command => ({ ...command, filesystemRequirements: streamRequirements[command.name]! }));
}

async function executeTrAsync(
  context: CommandContext,
  iter: AsyncIterator<Uint8Array> & { tryNextSync?: () => IteratorResult<Uint8Array> | undefined; syncReturn?: () => void },
  deleting: boolean,
  squeezing: boolean,
  mapping: Uint8Array,
  removed: Uint8Array,
  squeezingTable: Uint8Array,
  initialPrevious: number,
  alreadyOwnsShared: boolean,
): Promise<{ exitCode: number }> {
      const squeezed = squeezingTable;
      let previous = initialPrevious;
      const canTrySync = typeof iter.tryNextSync === "function";
      const ownsShared = alreadyOwnsShared || !sharedTrOutInUse;
      if (!alreadyOwnsShared && ownsShared) sharedTrOutInUse = true;
      let done = false;
      let chunks = 0;
      try {
        while (true) {
          let step = canTrySync ? iter.tryNextSync!() : undefined;
          if (step === undefined) step = await iter.next();
          if (step.done) { done = true; break; }
          if (++chunks % 64 === 0) await yieldTurn(context.signal);
          const chunk = step.value;
          context.signal.throwIfAborted();
          if (!chunk.length) continue;
          const useShared = ownsShared && chunk.length <= sharedTrOutBuffer.length;
          const buf = useShared ? sharedTrOutBuffer : new Uint8Array(chunk.length);
          if (!deleting && !squeezing) {
            for (let index = 0; index < chunk.length; index++) buf[index] = mapping[chunk[index]!]!;
            const p = useShared ? outputRange(context, buf, chunk.length) : output(context, buf);
            if (!isSyncResolved(p)) await p;
            continue;
          }
          let count = 0;
          if (!squeezing) {
            for (let index = 0; index < chunk.length; index++) {
              const byte = chunk[index]!;
              if (!removed[byte]) buf[count++] = byte;
            }
          } else if (!deleting) {
            for (let index = 0; index < chunk.length; index++) {
              const translated = mapping[chunk[index]!]!;
              if (translated === previous && squeezed[translated]) continue;
              buf[count++] = translated; previous = translated;
            }
          } else {
            for (let index = 0; index < chunk.length; index++) {
              const byte = chunk[index]!;
              if (removed[byte]) continue;
              const translated = mapping[byte]!;
              if (translated === previous && squeezed[translated]) continue;
              buf[count++] = translated; previous = translated;
            }
          }
          if (count) {
            const p = outputRange(context, buf, count);
            if (!isSyncResolved(p)) await p;
          }
        }
      } catch (error) {
        if (ownsShared) sharedTrOutBuffer = new Uint8Array(sharedTrOutBuffer.length);
        throw error;
      } finally {
        if (ownsShared) {
          sharedTrOutBuffer.fill(0);
          sharedTrOutInUse = false;
        }
        if (!done) {
          if (typeof iter.syncReturn === "function") iter.syncReturn();
          else await iter.return?.();
        }
      }
  return { exitCode: 0 };
}

async function executeCatGeneral(context: CommandContext): Promise<{ exitCode: number }> {
  const arguments_ = getCommandArguments(context);
  const names: ShellValue[] = [];
  let parsed;
  try {
    parsed = options(arguments_.args, "nbsvETAute", { help: false, number: "n", "number-nonblank": "b", "squeeze-blank": "s", "show-ends": "E", "show-tabs": "T", "show-nonprinting": "v", "show-all": "A" }, false, index => names.push(arguments_.values[index]!));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    await diagnostic(context, new UsageError(`${error.message}\nTry 'cat --help' for more information.`));
    return { exitCode: 1 };
  }
  if (parsed.flags.has("help")) {
    await output(context, `Usage: cat [OPTION]... [FILE]...
Concatenate FILEs to standard output. With no FILE, or FILE -, read standard input.

  -n, --number             Number all output lines
  -b, --number-nonblank    Number nonempty output lines (overrides -n)
  -s, --squeeze-blank      Suppress repeated empty output lines
  -E, --show-ends          Display $ at each line end
  -T, --show-tabs          Display TAB characters as ^I
  -v, --show-nonprinting   Display nonprinting characters
  -A, --show-all           Equivalent to -vET
  -e                      Equivalent to -vE
  -t                      Equivalent to -vT
  -u                      Accepted for compatibility; ignored
      --help              Display this help and exit
      --                  End options; remaining arguments are filenames
`);
    return { exitCode: 0 };
  }
  assertInputRequirements(context, parsed.operands);
  const outputFile = context.stdoutFile;
  let outputEntry: ResolvedFusePath | undefined;
  if (outputFile) {
    try { outputEntry = await resolveFusePath(context.fs, outputFile.path, { signal: context.signal }); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
    }
  }
  const checkInput = async (name: ShellValue): Promise<void> => {
    if (outputEntry?.attr.type !== "file") return;
    const path = shellValueText(name) === "-" ? "/dev/stdin" : pathOf(context, name);
    let same: boolean;
    if (typeof path === "string" && context.shellPredicates?.sameFile) {
      same = await context.shellPredicates.sameFile(path, "/dev/stdout");
    } else {
      const inputEntry = await resolveFusePath(context.fs, path, {signal:context.signal});
      try {
        same = await compareCopyIdentity(context.fs, inputEntry, outputEntry, { signal: context.signal }) === "same";
      } finally { await inputEntry.forget(); }
    }
    if (!same) return;
    // Earlier operands may have grown the output since it was opened. An alias
    // is harmless only when this input has no remaining bytes to copy.
    const attr = await context.shellPredicates?.descriptorStat?.(1)
      ?? await context.fs.getattr(outputEntry.ino, undefined, { signal: context.signal });
    const position = shellValueText(name) === "-" ? context.stdinInput?.position ?? 0 : 0;
    if (position < attr.size) throw new PublicDiagnostic(`${streamName(name)}: input file is output file`);
  };
  if (parsed.flags.has("A")) for (const flag of ["v", "E", "T"]) parsed.flags.add(flag);
  if (parsed.flags.has("e")) { parsed.flags.add("v"); parsed.flags.add("E"); }
  if (parsed.flags.has("t")) { parsed.flags.add("v"); parsed.flags.add("T"); }
  const caller = context;
  const needOperation = parsed.operands.length > 0 && !parsed.operands.includes("-") && (
    Boolean(context.stdout.ownedOutput) ||
    !(parsed.flags.size === 0 || (parsed.flags.size === 1 && parsed.flags.has("u")))
  );
  const operation = needOperation ? createOutputOperation(context, context.stdout) : undefined;
  if (operation) context = Object.assign(Object.create(context), { signal: operation.signal, stdout: operation.output });
  try {
    const state = { exitCode: 0 };
    let chunks = 0;
    if (parsed.flags.size === 0 || (parsed.flags.size === 1 && parsed.flags.has("u"))) {
      for (const name of names.length ? names : ["-"]) {
        try {
          await checkInput(name);
          const iter = input(context, name)[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
            tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
          };
          if (typeof iter.tryNextSync === "function") {
            let done = false;
            try {
              while (true) {
                const syncRes = iter.tryNextSync();
                if (syncRes !== undefined) {
                  if (syncRes.done) { done = true; break; }
                  if (++chunks % 64 === 0) await yieldTurn(context.signal);
                  const p = output(context, syncRes.value);
                  if (!isSyncResolved(p)) await p;
                  continue;
                }
                const asyncRes = await iter.next();
                if (asyncRes.done) { done = true; break; }
                if (++chunks % 64 === 0) await yieldTurn(context.signal);
                const p = output(context, asyncRes.value);
                if (!isSyncResolved(p)) await p;
              }
            } finally {
              if (!done) await iter.return?.();
            }
          } else {
            for await (const chunk of { [Symbol.asyncIterator]: () => iter }) {
              if (++chunks % 64 === 0) await yieldTurn(context.signal);
              const p = output(context, chunk);
              if (!isSyncResolved(p)) await p;
            }
          }
        } catch (error) {
          await diagnostic(context, error, name);
          state.exitCode = 1;
        }
      }
      return state;
    }
    const source = combinedInput(context, names, state, checkInput);
    operation?.registerCleanup(async () => { await source[Symbol.asyncIterator]().return?.(); });
    if (![...parsed.flags].some(flag => flag !== "u")) {
      for await (const chunk of source) {
        if (++chunks % 64 === 0) await yieldTurn(context.signal);
        await output(context, chunk);
      }
      return state;
    }
    let lineStart = true;
    let blankCount = 0;
    let number = 1;
    let pendingCr = false;
    const flagS = parsed.flags.has("s");
    const flagB = parsed.flags.has("b");
    const flagN = parsed.flags.has("n");
    const flagE = parsed.flags.has("E");
    const flagT = parsed.flags.has("T");
    const flagV = parsed.flags.has("v");
    const showEndsOnlyCr = flagE && !flagV;
    const outBuf = new Uint8Array(16384);
    let outUsed = 0;
    for await (const chunk of source) {
      if (++chunks % 64 === 0) await yieldTurn(context.signal);
      for (let i = 0; i < chunk.length; i++) {
        const byte = chunk[i]!;
        if (pendingCr) {
          pendingCr = false;
          if (byte === 10) {
            outBuf[outUsed++] = 94;
            outBuf[outUsed++] = 77;
          } else {
            outBuf[outUsed++] = 13;
          }
        }
        if (lineStart && byte === 10 && flagS && blankCount > 0) continue;
        if (lineStart && (flagB ? byte !== 10 : flagN)) {
          const digits = String(number++);
          const pad = 6 - digits.length;
          for (let k = 0; k < pad; k++) outBuf[outUsed++] = 32;
          for (let k = 0; k < digits.length; k++) outBuf[outUsed++] = digits.charCodeAt(k);
          outBuf[outUsed++] = 9;
        }
        if (byte === 10) {
          if (flagE) outBuf[outUsed++] = 36;
          outBuf[outUsed++] = 10;
          blankCount = lineStart ? blankCount + 1 : 0;
          lineStart = true;
        } else {
          lineStart = false;
          blankCount = 0;
          if (byte === 13 && showEndsOnlyCr) {
            pendingCr = true;
          } else if (byte === 9) {
            if (flagT) {
              outBuf[outUsed++] = 94;
              outBuf[outUsed++] = 73;
            } else {
              outBuf[outUsed++] = byte;
            }
          } else if (flagV) {
            let visible = byte;
            if (visible >= 128) {
              outBuf[outUsed++] = 77;
              outBuf[outUsed++] = 45;
              visible -= 128;
            }
            if (visible < 32) {
              outBuf[outUsed++] = 94;
              outBuf[outUsed++] = visible + 64;
            } else if (visible === 127) {
              outBuf[outUsed++] = 94;
              outBuf[outUsed++] = 63;
            } else {
              outBuf[outUsed++] = visible;
            }
          } else {
            outBuf[outUsed++] = byte;
          }
        }
        if (outUsed >= 8192) {
          await output(context, outBuf.slice(0, outUsed));
          outUsed = 0;
        }
      }
      if (outUsed > 0) {
        await output(context, outBuf.slice(0, outUsed));
        outUsed = 0;
      }
    }
    if (pendingCr) await output(context, Uint8Array.of(13));
    return state;
  } catch (error) {
    caller.signal.throwIfAborted();
    if (operation?.signal.aborted && operation.signal.reason instanceof FsError && operation.signal.reason.code === "EPIPE") return { exitCode: 141 };
    throw error;
  } finally { try { await operation?.close(); } finally { await outputEntry?.forget(); } }
}

async function countFileBytes(context: CommandContext, name: ShellValue): Promise<number> {
  const file = await openCommandFile(context, pathOf(context, name), { flag: "r", access: "read" });
  try {
    if (file.attr.type === "file" && (await file.fileInfo())?.seekable === true) {
      // Inspect the opened inode, not the width prepass or a cached pathname.
      // Live handles count the size at this observation; snapshots retain theirs.
      const attr = await file.getattr();
      if (attr.type === "file" && attr.size >= 0n && attr.size <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const size = Number(attr.size);
        context.inputBudget?.check(size);
        return size;
      }
    }
    // Unsupported and special inputs keep the same read handle and byte budget.
    let total = 0, sinceYield = 0;
    while (true) {
      if (sinceYield >= 4 * 1024 * 1024) { await yieldTurn(context.signal); sinceYield = 0; }
      const chunk = await file.read(BigInt(total), 65536);
      if (!(chunk instanceof Uint8Array) || chunk.length > 65536) throw new FsError("EIO", { syscall: "read" });
      if (!chunk.length) return total;
      total += chunk.length;
      sinceYield += chunk.length;
      context.inputBudget?.check(total);
    }
  } finally { await file.release(); }
}

async function executeWcSlow(context: Parameters<CommandDefinition["execute"]>[0]) {
      let chunks = 0;
      if (context.args.length === 1 && (context.args[0] === "-l" || context.args[0] === "-c")) {
        const countLines = context.args[0] === "-l";
        assertInputRequirements(context, ["-"]);
        let count = 0;
        let inputBytes = 0;
        try {
          const iter = input(context, "-")[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
            tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
            syncReturn?: () => void;
          };
          let done = false;
          try {
            while (true) {
              let chunk: Uint8Array;
              const syncRes = typeof iter.tryNextSync === "function" ? iter.tryNextSync() : undefined;
              if (syncRes !== undefined) {
                if (syncRes.done) { done = true; break; }
                chunk = syncRes.value;
              } else {
                const asyncRes = await iter.next();
                if (asyncRes.done) { done = true; break; }
                chunk = asyncRes.value;
              }
              if (++chunks % 64 === 0) await yieldTurn(context.signal);
              context.signal.throwIfAborted();
              inputBytes += chunk.byteLength;
              context.inputBudget?.check(inputBytes);
              if (countLines) {
                for (let pos = chunk.indexOf(10); pos !== -1; pos = chunk.indexOf(10, pos + 1)) count++;
              } else {
                count += chunk.length;
              }
            }
          } finally {
            if (!done) {
              if (typeof iter.syncReturn === "function") iter.syncReturn();
              else await iter.return?.();
            }
          }
          const p = output(context, `${count}\n`);
          if (!isSyncResolved(p)) await p;
          return { exitCode: 0 };
        } catch (error) {
          await diagnostic(context, error);
          return { exitCode: 1 };
        }
      }
      const arguments_ = getCommandArguments(context);
      const names: ShellValue[] = [];
      const parsed = options(arguments_.args, "lwcmL", { lines: "l", words: "w", bytes: "c", chars: "m", "max-line-length": "L", total: "total:", "files0-from": "files0:" }, false, index => names.push(arguments_.values[index]!));
      const totalMode = value(parsed, "total") ?? "auto";
      if (!["auto", "always", "only", "never"].includes(totalMode)) throw new UsageError(`invalid argument '${totalMode}' for '--total'`);
      if (!["l", "w", "m", "c", "L"].some(flag => parsed.flags.has(flag))) for (const flag of ["l", "w", "c"]) parsed.flags.add(flag);
      const selected = ["l", "w", "m", "c", "L"].filter(flag => parsed.flags.has(flag));
      const files0From = value(parsed, "files0");
      if (files0From !== undefined) {
        if (names.length) {
          await diagnostic(context, new UsageError(`extra operand '${streamName(names[0]!)}'\nfile operands cannot be combined with --files0-from\nTry 'wc --help' for more information.`));
          return { exitCode: 1 };
        }
        const fBytes = files0From === "-" ? await collectBytes(context.stdin, { signal: context.signal }) : await readFuseFile(context.fs, pathOf(context, files0From), { signal: context.signal, maxBytes: Number.MAX_SAFE_INTEGER });
        const fText = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(fBytes);
        const fParts = fText.endsWith("\0") ? fText.slice(0, -1).split("\0") : (fText.length === 0 ? [] : fText.split("\0"));
        parsed.operands.push(...fParts);
        names.push(...fParts);
      }
      if (!names.length && files0From === undefined) names.push("-");
      assertInputRequirements(context, names.map(shellValueText));
      const totals: Record<string, number> = { l: 0, w: 0, m: 0, c: 0, L: 0 };
      const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C.UTF-8";
      const singleByte = locale === "C" || locale === "POSIX";
      const posix = Object.hasOwn(context.env, "POSIXLY_CORRECT");
      let width = 1;
      // GNU wc keeps stdin filename lists at the streaming column width.
      if (files0From !== "-" && totalMode !== "only" && (names.length > 1 || selected.length > 1)) {
        let totalSize = 0n;
        for (const name of names) {
          if (shellValueText(name) === "") continue;
          if (shellValueText(name) === "-") { width = Math.max(width, 7); continue; }
          assertCommandRequirements(context, countRequirements, ["width"]);
          try {
            const stat = await statFusePath(context.fs, pathOf(context, name), { signal: context.signal });
            if (stat.type !== "file") width = Math.max(width, 7);
            else totalSize += stat.size;
          } catch { context.signal.throwIfAborted(); }
        }
        width = Math.max(width, totalSize.toString().length);
      }
      let exitCode = 0;
      const print = async (counts: Record<string, number>, name?: ShellValue) => {
        const countsText = selected.map(flag => String(counts[flag]).padStart(width)).join(" ");
        const p = output(context, name === undefined ? `${countsText}\n` : concatenate([encoder.encode(`${countsText} `), shellValueBytes(name), encoder.encode("\n")]));
        if (!isSyncResolved(p)) await p;
      };
      for (const [index, name] of names.entries()) {
        if (files0From === "-" && shellValueText(name) === "-") {
          await diagnostic(context, new UsageError("when reading file names from stdin, no file name of '-' allowed"));
          exitCode = 1;
          continue;
        }
        if (files0From !== undefined && shellValueText(name) === "") {
          await diagnostic(context, new UsageError(`${files0From}:${index + 1}: invalid zero-length file name`));
          exitCode = 1;
          continue;
        }
        const counts: Record<string, number> = { l: 0, w: 0, m: 0, c: 0, L: 0 };
        let columns = 0;
        const lineWidth = (point: number) => {
          if (point === 10 || point === 13 || point === 12) {
            counts.L = Math.max(counts.L!, columns);
            columns = 0;
          } else if (point === 9) columns += 8 - columns % 8;
          else columns += singleByte ? Number(point >= 32 && point < 127) : wcDisplayWidth(point);
        };
        let inWord = false;
        const word = (whitespace: boolean, printable: boolean) => {
          if (whitespace) inWord = false;
          else if (printable) {
            if (!inWord) counts.w!++;
            inWord = true;
          }
        };
        const needsWords = parsed.flags.has("w");
        const hasL = parsed.flags.has("L");
        const needsText = needsWords || parsed.flags.has("m") || hasL;
        const needsLines = parsed.flags.has("l");
        const utf8 = (needsText && !singleByte) ? wcUtf8(point => {
          if (point !== undefined) counts.m!++;
          if (needsWords) word(point !== undefined && wcSpace(point, posix), point !== undefined && point >= 32 && !(point >= 127 && point < 160));
          if (hasL && point !== undefined) lineWidth(point);
        }) : undefined;
        try {
          if (shellValueText(name) !== "-" && !needsText && !needsLines) {
            counts.c = await countFileBytes(context, name);
          } else {
          const iter = input(context, name)[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
            tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
            syncReturn?: () => void;
          };
          const canTrySync = typeof iter.tryNextSync === "function";
          let done = false;
          try {
          while (true) {
            let step = canTrySync ? iter.tryNextSync!() : undefined;
            if (step === undefined) step = await iter.next();
            if (step.done) { done = true; break; }
            if (++chunks % 64 === 0) await yieldTurn(context.signal);
            const chunk = step.value;
            context.signal.throwIfAborted();
            counts.c! += chunk.length;
            context.inputBudget?.check(counts.c!);
            if (!needsText) {
              if (needsLines) {
                for (let pos = chunk.indexOf(10); pos !== -1; pos = chunk.indexOf(10, pos + 1)) counts.l!++;
              }
              continue;
            }
            if (singleByte) {
              let l = counts.l!, w = counts.w!, maxL = counts.L!;
              for (let i = 0; i < chunk.length; i++) {
                const byte = chunk[i]!;
                if (byte === 10) {
                  l++;
                  inWord = false;
                  if (hasL) { if (columns > maxL) maxL = columns; columns = 0; }
                } else if (byte === 32 || (byte >= 9 && byte <= 13)) {
                  inWord = false;
                  if (hasL) {
                    if (byte === 9) columns += 8 - (columns & 7);
                    else if (byte === 13 || byte === 12) { if (columns > maxL) maxL = columns; columns = 0; }
                    else if (byte === 32) columns++;
                  }
                } else if (byte >= 33 && byte < 127) {
                  if (!inWord) { w++; inWord = true; }
                  if (hasL) columns++;
                }
              }
              counts.l = l; counts.w = w; counts.L = maxL;
              counts.m! += chunk.length;
            } else {
              let asciiEnd = 0;
              if (!utf8!.hasRemaining()) {
                let l = counts.l!, w = counts.w!, maxL = counts.L!;
                for (; asciiEnd < chunk.length; asciiEnd++) {
                  const byte = chunk[asciiEnd]!;
                  if (byte >= 0x80) break;
                  if (byte === 10) {
                    l++;
                    inWord = false;
                    if (hasL) { if (columns > maxL) maxL = columns; columns = 0; }
                  } else if (byte === 32 || (byte >= 9 && byte <= 13)) {
                    inWord = false;
                    if (hasL) {
                      if (byte === 9) columns += 8 - (columns & 7);
                      else if (byte === 13 || byte === 12) { if (columns > maxL) maxL = columns; columns = 0; }
                      else if (byte === 32) columns++;
                    }
                  } else if (byte >= 33 && byte < 127) {
                    if (!inWord) { w++; inWord = true; }
                    if (hasL) columns++;
                  }
                }
                counts.l = l; counts.w = w; counts.L = maxL;
                counts.m! += asciiEnd;
              }
              if (asciiEnd < chunk.length) {
                if (needsLines) for (let i = asciiEnd; i < chunk.length; i++) if (chunk[i] === 10) counts.l!++;
                utf8!.write(asciiEnd === 0 ? chunk : chunk.subarray(asciiEnd));
              }
            }
          }
          } finally {
            if (!done) {
              if (typeof iter.syncReturn === "function") iter.syncReturn();
              else await iter.return?.();
            }
          }
          }
          if (needsText && !singleByte) utf8!.finish();
          counts.L = Math.max(counts.L!, columns);
          for (const field of ["l", "w", "m", "c"]) totals[field]! += counts[field]!;
          totals.L = Math.max(totals.L!, counts.L!);
          if (totalMode !== "only") await print(counts, parsed.operands.length ? name : undefined);
        } catch (error) {
          await diagnostic(context, error, name);
          if (totalMode !== "only" && error instanceof FsError && error.code === "EISDIR") await print(counts, parsed.operands.length ? name : undefined);
          exitCode = 1;
        }
      }
      if (totalMode === "only") await print(totals);
      else if (totalMode === "always" || (totalMode === "auto" && names.length > 1)) await print(totals, "total");
  return { exitCode };
}
