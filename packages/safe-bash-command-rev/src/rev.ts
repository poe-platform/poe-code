import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { FsError, type CommandDefinition } from "safe-bash-contracts";
import { options, UsageError } from "safe-bash-io-engine/internal";
import { command, InputFailure, records, type Session, type StreamFormatLimits } from "safe-bash-text-stream-engine/stream-format/shared";

function localeEncoding(locale: string): "ascii" | "utf8" | TextDecoder {
  if (locale === "C" || locale === "POSIX") return "ascii";
  const codeset = locale.split("@", 1)[0]!.split(".").at(-1)!.toLowerCase();
  if (codeset === "utf8" || codeset === "utf-8") return "utf8";
  if (["ascii", "us-ascii", "ansi_x3.4-1968"].includes(codeset)) return "ascii";
  try {
    const decoder = new TextDecoder(codeset, { fatal: true, ignoreBOM: true });
    // Records use ASCII newline delimiters and preserve original character bytes.
    // Stateful and UTF-16 encodings cannot use that representation.
    if (!decoder.encoding.startsWith("utf-16") && decoder.encoding !== "iso-2022-jp") return decoder;
  } catch { /* The portable decoder does not support this codeset. */ }
  throw new UsageError(`unsupported character encoding locale: '${locale}'`);
}

async function reverseInto(bytes: Uint8Array, encoding: ReturnType<typeof localeEncoding>, session: Session, result: Uint8Array, outputOffset: number, delimiter?: number): Promise<boolean> {
  for (let offset = 0; offset < bytes.length;) {
    const s = session.step();
    if (s) await s;
    const first = bytes[offset]!;
    let width = 1;
    if (encoding === "ascii") {
      if (first >= 128) return false;
    } else if (encoding === "utf8") {
      if (first >= 128) {
        width = first >= 194 && first <= 223 ? 2 : first >= 224 && first <= 239 ? 3 : first >= 240 && first <= 244 ? 4 : 0;
        if (!width || offset + width > bytes.length) return false;
        for (let position = 1; position < width; position++) {
          const next = bytes[offset + position]!;
          if (next < 128 || next > 191) return false;
        }
        const second = bytes[offset + 1]!;
        if (first === 224 && second < 160 || first === 237 && second >= 160 || first === 240 && second < 144 || first === 244 && second > 143) return false;
      }
    } else {
      let end = offset;
      let character = "";
      while (!character && end < bytes.length) {
        const step = session.step();
        if (step) await step;
        try { character = encoding.decode(bytes.subarray(end, ++end), { stream: true }); }
        catch { return false; }
      }
      if (!character) return false;
      width = end - offset;
    }
    const destination = outputOffset + bytes.length - offset - width;
    for (let index = 0; index < width; index++) result[destination + index] = bytes[offset + index]!;
    offset += width;
  }
  if (typeof encoding !== "string") {
    try { encoding.decode(); }
    catch { return false; }
  }
  if (delimiter !== undefined) result[outputOffset + bytes.length] = delimiter;
  return true;
}

export function createRevWithSettings(limits: StreamFormatLimits): CommandDefinition {
  return command("rev", limits, async session => {
    const operands: string[] = [];
    let zero = false, ended = false;
    for (const argument of session.context.args) {
      if (ended || argument === "-" || !argument.startsWith("-")) {
        operands.push(argument);
        if (session.context.env.POSIXLY_CORRECT !== undefined) ended = true;
        continue;
      }
      if (argument === "--") { ended = true; continue; }
      const spellings = argument.startsWith("--") ? [argument] : [...argument.slice(1)].map(flag => `-${flag}`);
      for (const spelling of spellings) {
        const parsed = options([spelling], "0hV", { zero: "0", help: "h", version: "V" });
        if (parsed.flags.has("0")) { zero = true; continue; }
        await session.text(parsed.flags.has("V")
          ? "rev (safe-bash virtual implementation)\n"
          : `Usage: rev [OPTION]... [FILE]...
Reverse characters in each input record.
With no FILE, read standard input.

  -0, --zero      use NUL instead of newline as the record delimiter
  -h, --help      display this help and exit
  -V, --version   display implementation information and exit
`);
        return;
      }
    }
    const delimiter = zero ? 0 : 10;
    const locale = session.context.env.LC_ALL || session.context.env.LC_CTYPE || session.context.env.LANG || "C";
    const encoding = localeEncoding(locale);
    await session.files(session.names(operands), async source => {
      const canBatch = limits.maxOutputBytes === Infinity && limits.maxChunkBytes >= 16384;
      const outBuf = new Uint8Array(16384);
      let outLen = 0;
      let flushedFirst = false;
      const flushOut = async (): Promise<void> => {
        if (outLen > 0) {
          flushedFirst = true;
          const slice = outBuf.subarray(0, outLen);
          outLen = 0;
          await session.output(slice);
        }
      };
      try {
        for await (const { bytes: record, terminated } of records(source, session, flushOut, delimiter)) {
          const size = record.length + (terminated ? 1 : 0);
          // Batches flush at 8192 bytes, leaving room for another short record.
          const buffered = canBatch && size <= 8192;
          const revBytes = buffered ? outBuf : new Uint8Array(size);
          if (!await reverseInto(record, encoding, session, revBytes, buffered ? outLen : 0, terminated ? delimiter : undefined)) {
            await flushOut();
            throw new PublicDiagnostic("fgetwc() failed: Invalid or incomplete multibyte or wide character");
          }
          if (buffered) {
            outLen += size;
            if (!flushedFirst || outLen >= 8192) await flushOut();
          } else {
            await flushOut();
            await session.output(revBytes);
          }
        }
      } catch (error) {
        if (error instanceof InputFailure && error.original instanceof FsError && error.original.code === "EISDIR") {
          await flushOut();
          throw new PublicDiagnostic("fgetwc() failed: Is a directory");
        }
        throw error;
      }
      await flushOut();
    }, operands.length > 0);
  });
}
