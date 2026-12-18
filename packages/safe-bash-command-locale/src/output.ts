import { writeBytes, type ByteSink, type CommandContext } from "safe-bash-contracts";
import type { LocaleValue } from "./categories.js";

const chunkCharacters = 1024;
const encoder = new TextEncoder();

export function checkBudget(context: CommandContext): void {
  context.signal.throwIfAborted();
  context.checkBudget?.();
}

/** Borrow input strings; admit only bounded formatting slices and encoded bytes. */
export async function writeOutput(context: CommandContext, sink: ByteSink, parts: Iterable<string>): Promise<void> {
  checkBudget(context);
  // One formatter slice and one encoder slice, each at most 1024 UTF-16 units.
  const releaseText = context.memoryBudget?.reserve(4 * chunkCharacters);
  let buffer: Uint8Array | undefined;
  let releaseBuffer: (() => void) | undefined;
  let used = 0;
  const flush = async (): Promise<void> => {
    if (!buffer || !used) return;
    checkBudget(context);
    await writeBytes({
      write(chunk) {
        const pending = sink.write(chunk);
        const release = releaseBuffer;
        releaseBuffer = undefined;
        // An aborted caller can finish before the sink relinquishes its bytes.
        return pending.finally(release);
      },
    }, buffer.subarray(0, used), context.signal);
    buffer = undefined;
    used = 0;
    checkBudget(context);
  };
  try {
    for (const part of parts) {
      checkBudget(context);
      for (let offset = 0; offset < part.length;) {
        checkBudget(context);
        if (!buffer) {
          releaseBuffer = context.memoryBudget?.reserve(3 * chunkCharacters);
          buffer = new Uint8Array(3 * chunkCharacters);
        }
        let end = Math.min(offset + chunkCharacters, part.length);
        const last = part.charCodeAt(end - 1);
        if (end < part.length && last >= 0xd800 && last <= 0xdbff) end--;
        const { read, written } = encoder.encodeInto(part.slice(offset, end), buffer.subarray(used));
        offset += read;
        used += written;
        if (buffer.length - used < 4) await flush();
      }
    }
    await flush();
    checkBudget(context);
  } finally {
    buffer = undefined;
    releaseBuffer?.();
    releaseText?.();
  }
}

export function* formatAssignment(name: string, value: string, quoted: boolean): Generator<string> {
  const special = quoted ? "$`\"\\" : "~|&;<>()$`\\\"' \t\n";
  yield name;
  yield quoted ? '="' : "=";
  for (let start = 0; start < value.length;) {
    if (special.includes(value[start]!)) {
      yield "\\";
      yield value[start++]!;
      continue;
    }
    let end = start;
    while (end < value.length && end - start < chunkCharacters && !special.includes(value[end]!)) end++;
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff
      && value.charCodeAt(end) >= 0xdc00 && value.charCodeAt(end) <= 0xdfff) end--;
    yield value.slice(start, end);
    start = end;
  }
  yield quoted ? '"\n' : "\n";
}

export function* formatValue(value: LocaleValue, quoted: boolean): Generator<string> {
  if (Array.isArray(value)) {
    let first = true;
    for (const item of value) {
      if (!first) yield ";";
      first = false;
      yield* formatValue(item, quoted);
    }
  } else {
    if (quoted && typeof value === "string") yield '"';
    yield typeof value === "string" ? value : String(value);
    if (quoted && typeof value === "string") yield '"';
  }
}
