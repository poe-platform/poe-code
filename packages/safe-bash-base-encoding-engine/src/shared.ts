import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FsError, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { quoteBytes } from "safe-bash-byte-codec-engine/quote";
import { decoder, encoder, pathOf, UsageError, type ParsedOptions } from "safe-bash-io-engine/internal";
import { ByteInputBudget } from "safe-bash-byte-input-engine/index";

export const blockSize = 8192;

export function validatedOption<Value>(parsed: ParsedOptions, key: string, parse: (text: string) => Value, fallback: Value): Value {
  let result = fallback;
  for (const text of parsed.values.get(key) ?? []) result = parse(text);
  return result;
}

export async function* sources(context: CommandContext, operands: readonly string[], maxInputBytes: number): ByteSource {
  const budget = new ByteInputBudget(maxInputBytes, context.inputBudget);
  let usedStdin = false;
  let emptyChunks = 0;
  for (const operand of operands.length ? operands : ["-"]) {
    budget.assertOpen(context.signal);
    let source: ByteSource;
    if (operand === "-") {
      if (usedStdin) continue;
      usedStdin = true;
      source = context.stdin;
    } else {
      const path = pathOf(context, operand);
      source = readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: blockSize });
    }
    let slicesSinceYield = 0;
    try {
      for await (const chunk of budget.read(source, context.signal)) {
        if (chunk.length === 0 && ++emptyChunks % 64 === 0) {
          await yieldTurn();
          context.signal.throwIfAborted();
        }
        for (let offset = 0; offset < chunk.length; offset += blockSize) {
          if (offset > 0 || ++slicesSinceYield >= 8) {
            slicesSinceYield = 0;
            await yieldTurn();
          }
          context.signal.throwIfAborted();
          yield chunk.subarray(offset, offset + blockSize);
        }
      }
    } catch (error) {
      if (operand !== "-" && error instanceof FsError && error.code === "ENOENT") {
        const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
        const filename = decoder.decode(quoteBytes(encoder.encode(operand), "filename", locale === "C.UTF-8" || locale === "C.utf8"));
        throw new PublicDiagnostic(`${filename}: No such file or directory`);
      }
      throw error;
    }
  }
}

export async function* range(source: ByteSource, skip: number, count: number): ByteSource {
  if (!skip && !count) return;
  for await (const chunk of source) {
    const skipped = Math.min(skip, chunk.length);
    skip -= skipped;
    const length = Math.min(count, chunk.length - skipped);
    if (length) {
      yield chunk.subarray(skipped, skipped + length);
      count -= length;
    }
    if (!skip && !count) return;
  }
  if (skip) throw new PublicDiagnostic("cannot skip past end of input");
}

/** Split input into rows of a positive integer width, retaining a final partial row. */
export async function* rows(source: ByteSource, width: number, memoryBudget?: CommandContext["memoryBudget"]): ByteSource {
  if (!Number.isInteger(width) || width <= 0) throw new RangeError("row width must be a positive integer");
  const releaseRow = memoryBudget?.reserve(width);
  try {
    const row = new Uint8Array(width);
    let used = 0;
    for await (const chunk of source) {
      let offset = 0;
      if (used > 0) {
        const length = Math.min(width - used, chunk.length);
        row.set(chunk.subarray(0, length), used);
        offset += length;
        used += length;
        if (used === width) {
          const release = memoryBudget?.reserve(width);
          try { yield row.slice(); }
          finally { release?.(); }
          used = 0;
        }
      }
      while (offset + width <= chunk.length) {
        yield chunk.subarray(offset, offset + width);
        offset += width;
      }
      if (offset < chunk.length) {
        const rem = chunk.length - offset;
        row.set(chunk.subarray(offset), 0);
        used = rem;
      }
    }
    if (used) {
      const release = memoryBudget?.reserve(used);
      try { yield row.slice(0, used); }
      finally { release?.(); }
    }
  } finally { releaseRow?.(); }
}

export function numeric(text: string, suffixes = false): number {
  let numberText = text;
  let multiplier = 1;
  if (suffixes && !/^0[xX][0-9a-fA-F]+$/u.test(text)) {
    const match = /^(.*?)(KiB|MiB|GiB|KB|MB|GB|[bkmKMG])$/u.exec(text);
    if (match) {
      numberText = match[1] || "1";
      multiplier = ({ b: 512, k: 1024, K: 1024, KiB: 1024, m: 1048576, M: 1048576, MiB: 1048576, G: 1073741824, GiB: 1073741824, KB: 1000, MB: 1000000, GB: 1000000000 } as Record<string, number>)[match[2]!]!;
    }
  }
  let parsed: number;
  if (/^0[xX][0-9a-fA-F]+$/u.test(numberText)) parsed = Number.parseInt(numberText.slice(2), 16);
  else if (/^0[0-7]*$/u.test(numberText)) parsed = Number.parseInt(numberText, 8);
  else if (/^[1-9][0-9]*$/u.test(numberText)) parsed = Number(numberText);
  else throw new UsageError(`invalid number '${text}'`);
  parsed *= multiplier;
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`number out of range '${text}'`);
  return parsed;
}

export function addOffset(offset: number, length: number): number {
  const result = offset + length;
  if (!Number.isSafeInteger(result)) throw new PublicDiagnostic("input address exceeds safe integer range");
  return result;
}
