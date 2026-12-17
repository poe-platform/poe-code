import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import type { CommandDefinition } from "safe-bash-contracts";
import { options, UsageError } from "safe-bash-io-engine/internal";
import { command, records, type Session, type StreamFormatLimits } from "safe-bash-text-stream-engine/stream-format/shared";

async function validPrefix(bytes: Uint8Array, session: Session): Promise<number> {
  for (let offset = 0; offset < bytes.length;) {
    const s = session.step();
    if (s) await s;
    const first = bytes[offset]!;
    if (first < 128) { offset++; continue; }
    const width = first >= 194 && first <= 223 ? 2 : first >= 224 && first <= 239 ? 3 : first >= 240 && first <= 244 ? 4 : 0;
    if (!width || offset + width > bytes.length) return offset;
    for (let position = 1; position < width; position++) {
      const next = bytes[offset + position]!;
      if (next < 128 || next > 191) return offset;
    }
    const second = bytes[offset + 1]!;
    if (first === 224 && second < 160 || first === 237 && second >= 160 || first === 240 && second < 144 || first === 244 && second > 143) return offset;
    offset += width;
  }
  return bytes.length;
}

async function reversed(bytes: Uint8Array, utf8: boolean, session: Session, delimiter?: number): Promise<Uint8Array> {
  const result = new Uint8Array(bytes.length + (delimiter === undefined ? 0 : 1));
  if (!utf8) {
    const s = session.step(bytes.length);
    if (s) await s;
    for (let i = 0, j = bytes.length - 1; i < bytes.length; i++, j--) result[i] = bytes[j]!;
    if (delimiter !== undefined) result[bytes.length] = delimiter;
    return result;
  }
  let destination = 0;
  for (let end = bytes.length; end > 0;) {
    const s = session.step();
    if (s) await s;
    let start = end - 1;
    while (start > 0 && (bytes[start]! & 192) === 128) start--;
    const width = end - start;
    if (width === 1) {
      result[destination++] = bytes[start]!;
    } else {
      result.set(bytes.subarray(start, end), destination);
      destination += width;
    }
    end = start;
  }
  if (delimiter !== undefined) result[destination] = delimiter;
  return result;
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
    const locale = session.context.env.LC_ALL || session.context.env.LC_CTYPE || session.context.env.LANG || "C.UTF-8";
    const utf8 = /(?:^|[._-])utf-?8(?:@.*)?$/iu.test(locale);
    if (!utf8 && locale !== "C" && locale !== "POSIX") throw new UsageError(`unsupported character encoding locale: '${locale}'`);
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
      for await (const { bytes: record, terminated } of records(source, session, flushOut, delimiter)) {
        if (utf8 && await validPrefix(record, session) !== record.length) {
          await flushOut();
          throw new PublicDiagnostic("fgetwc() failed: Invalid or incomplete multibyte or wide character");
        }
        const revBytes = await reversed(record, utf8, session, terminated ? delimiter : undefined);
        if (canBatch && revBytes.length <= 8192) {
          if (outLen + revBytes.length > 16384) await flushOut();
          outBuf.set(revBytes, outLen);
          outLen += revBytes.length;
          if (!flushedFirst || outLen >= 8192) await flushOut();
        } else {
          await flushOut();
          await session.output(revBytes);
        }
      }
      await flushOut();
    }, operands.length > 0);
  });
}
