import { latin1Text } from "safe-bash-byte-engine";
import { bytesFrom, concatBytes, filledBytes, equalBytes } from "safe-bash-byte-engine";
import { getCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { diagnostic, integer, options, UsageError } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { BytePattern } from "safe-bash-regex-engine/text/regex";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { command, forEachRecord, type Session, type StreamFormatLimits } from "safe-bash-text-stream-engine/stream-format/shared";

type Style = "a" | "t" | "n" | BytePattern;

const longOptions: Record<string, string | false> = {
  "header-numbering": "h", "body-numbering": "b", "footer-numbering": "f",
  "starting-line-number": "v", "line-increment": "i", "no-renumber": "p",
  "join-blank-lines": "l", "number-separator": "s", "number-width": "w",
  "number-format": "n", "section-delimiter": "d",
  help: false, version: false,
};

class PatternBudget extends Budget {
  constructor(readonly session: Session) {
    super({ ...session.context, signal: session.signal }, { maxSteps: session.limits.maxSteps, maxBufferBytes: session.limits.maxRecordBytes });
  }
  override step(count = 1): void { this.session.charge(count); }
}

function style(text: string, bytes: Uint8Array | undefined): Style | undefined {
  const first = text[0];
  if (first === "a" || first === "t" || first === "n") return first;
  if (text.startsWith("p")) return new BytePattern(latin1Text(bytes!.subarray(1)), false, false, "nl");
}

function numericArgument(text: string): string {
  let start = 0;
  while (start < text.length && " \t\n\r\v\f".includes(text[start]!)) start++;
  return text.slice(start);
}

function signed(text: string): bigint {
  if (!/^[+-]?\d+$/u.test(numericArgument(text))) throw new UsageError(`invalid line number: '${text}'`);
  const number = BigInt(text);
  if (number < -(1n << 63n) || number >= 1n << 63n) throw new UsageError(`line number out of range: '${text}'`);
  return number;
}

function blankGroup(text: string): bigint {
  if (!/^[+-]?\d+$/u.test(numericArgument(text))) throw new UsageError(`invalid line number of blank lines: '${text}'`);
  const count = BigInt(text);
  if (count < 0n) throw new UsageError(`invalid line number of blank lines: '${text}'`);
  // GNU 9.10's XTOINT_MAX_QUIET also clamps nonnegative zero to the minimum.
  if (count === 0n) return 1n;
  // GNU nl quietly saturates positive overflow at INTMAX_MAX.
  return count < 1n << 63n ? count : (1n << 63n) - 1n;
}

export function createNlWithSettings(limits: StreamFormatLimits): CommandDefinition {
  return command("nl", limits, async session => {
    const arguments_ = getCommandArguments(session.context);
    const styles = new Map<string, Uint8Array>();
    let separator = bytesFrom("\t");
    let header: Style = "n", body: Style = "t", footer: Style = "n";
    let start = 1n, increment = 1n;
    let join = 1n;
    let width = 6, format = "rn";
    let information: string | undefined;
    let delimiter: Uint8Array = bytesFrom("\\:");
    const errors: UsageError[] = [];
    let parsed;
    try {
      parsed = options(session.context.args, "h:b:f:v:i:pl:s:w:n:d:", longOptions, session.context.env.POSIXLY_CORRECT !== undefined, undefined, (key, index, offset) => {
        if (key === "s") separator = bytesFrom(arguments_.bytes(index)!.subarray(offset));
        if (key === "d") {
          const next = arguments_.bytes(index)!.subarray(offset);
          if (next.length === 1 || next.length === 2) {
            // GNU 9.10 short updates keep the current length, even when disabled.
            delimiter = concatBytes([next.subarray(0, delimiter.length), delimiter.subarray(next.length)]);
          } else {
            delimiter = next;
          }
        }
        if (key === "h" || key === "b" || key === "f") styles.set(key, arguments_.bytes(index)!.subarray(offset));
      }, (key, text) => {
        if (key === "help" || key === "version") {
          information = gnuInformationSync("nl", [`--${key}`]);
          return false;
        }
        if (text === undefined) return;
        switch (key) {
          case "h": case "b": case "f": {
            const next = style(text, styles.get(key));
            if (next === undefined) errors.push(new UsageError(`invalid numbering style: '${text}'`));
            else if (key === "h") header = next;
            else if (key === "b") body = next;
            else footer = next;
            break;
          }
          case "v": start = signed(text); break;
          case "i": increment = signed(text); break;
          case "l": join = blankGroup(text); break;
          case "w":
            width = integer(numericArgument(text), 1);
            if (width > 2147483647) throw new UsageError(`invalid number '${text}'`);
            break;
          case "n":
            if (!["ln", "rn", "rz"].includes(text)) errors.push(new UsageError(`invalid line numbering format: '${text}'`));
            else format = text;
            break;
        }
      }, error => { errors.push(error); });
    } finally {
      // GNU defers syntax/style/format failures, preserving diagnostics before a fatal option.
      for (const error of errors) await diagnostic(session.context, error);
    }
    if (information !== undefined) {
      await session.text(information);
      return;
    }
    if (errors.length) {
      session.failed = true;
      return;
    }
    session.check(width + separator.length, limits.maxRecordBytes, "number field");
    session.admitOutput(width + separator.length);
    const delimiters = [1, 2, 3].map(count => concatBytes(Array.from({ length: count }, () => delimiter)));
    const dLen = delimiter.length;
    const d0 = dLen > 0 ? delimiter[0]! : -1;
    const budget = new PatternBudget(session);
    async function padding(size: number, byte = 32): Promise<void> {
      while (size > 0) {
        const count = Math.min(size, 16384, limits.maxChunkBytes);
        await session.output(filledBytes(count, byte));
        size -= count;
      }
    }
    const canBatch = limits.maxOutputBytes === Infinity && limits.maxChunkBytes >= 16384;
    const outBuf = new Uint8Array(16384);
    let outUsed = 0;
    let flushedFirst = false;
    const flushOut = async (): Promise<void> => {
      if (outUsed > 0) {
        flushedFirst = true;
        const chunk = outBuf.slice(0, outUsed);
        outUsed = 0;
        await session.output(chunk);
        await session.buffered.flush();
      }
    };
    let current: Style = body, number = start, blanks = 0n;
    await session.files(session.names(parsed.operands), async source => {
      try {
        await forEachRecord(source, session, (record): void | Promise<void> => {
          let section = -1;
          if (
            dLen > 0 &&
            record[0] === d0 &&
            (record.length === dLen || record.length === dLen * 2 || record.length === dLen * 3)
          ) {
            const bytes = bytesFrom(record.buffer, record.byteOffset, record.byteLength);
            section = delimiters.findIndex(candidate => equalBytes(candidate, bytes));
          }
          if (section >= 0) {
            current = section === 0 ? footer : section === 1 ? body : header;
            if (!parsed.flags.has("p")) number = start;
            if (canBatch) {
              session.admitOutput(outUsed + 1);
              if (outUsed + 1 <= outBuf.length && flushedFirst && outUsed + 1 < 8192) {
                outBuf[outUsed++] = 10;
                return;
              }
              return (async () => {
                if (outUsed + 1 > outBuf.length) await flushOut();
                outBuf[outUsed++] = 10;
                if (!flushedFirst || outUsed >= 8192) await flushOut();
              })();
            } else {
              return session.text("\n");
            }
          }
          if (current !== "a" && current !== "t" && current !== "n") {
            const patternStyle = current;
            return (async () => {
              const numbered = (await patternStyle.find(latin1Text(bytesFrom(record.buffer, record.byteOffset, record.byteLength)), budget)) !== undefined;
              await emitRecord(record, numbered);
            })();
          }
          let numbered: boolean;
          if (current === "a") {
            numbered = record.length > 0 || ++blanks === join;
            if (numbered) blanks = 0n;
          } else if (current === "t") numbered = record.length > 0;
          else numbered = false;
          if (canBatch) {
            if (numbered) {
              if (number < -(1n << 63n) || number >= 1n << 63n) throw new UsageError("line number overflow");
              const label = number.toString();
              const pad = Math.max(0, width - label.length);
              const totalLen = label.length + pad + separator.length + record.length + 1;
              if (totalLen <= outBuf.length && outUsed + totalLen <= outBuf.length) {
                session.admitOutput(outUsed + totalLen);
                if (format === "ln") {
                  for (let i = 0; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
                  outBuf.fill(32, outUsed, outUsed + pad);
                  outUsed += pad;
                } else if (format === "rz" && number < 0n) {
                  outBuf[outUsed++] = 45;
                  outBuf.fill(48, outUsed, outUsed + pad);
                  outUsed += pad;
                  for (let i = 1; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
                } else {
                  outBuf.fill(format === "rz" ? 48 : 32, outUsed, outUsed + pad);
                  outUsed += pad;
                  for (let i = 0; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
                }
                outBuf.set(separator, outUsed);
                outUsed += separator.length;
                outBuf.set(record, outUsed);
                outUsed += record.length;
                outBuf[outUsed++] = 10;
                number += increment;
                if (!flushedFirst || outUsed >= 8192) return flushOut();
                return;
              }
            } else {
              const padLen = width + separator.length;
              const totalLen = padLen + record.length + 1;
              if (totalLen <= outBuf.length && outUsed + totalLen <= outBuf.length) {
                session.admitOutput(outUsed + totalLen);
                outBuf.fill(32, outUsed, outUsed + padLen);
                outUsed += padLen;
                outBuf.set(record, outUsed);
                outUsed += record.length;
                outBuf[outUsed++] = 10;
                if (!flushedFirst || outUsed >= 8192) return flushOut();
                return;
              }
            }
          }
          return emitRecord(record, numbered);
        }, flushOut);
      } finally {
        if (!session.signal.aborted) {
          await flushOut();
          await session.buffered.flush();
        }
      }
      async function emitRecord(record: Uint8Array, numbered: boolean): Promise<void> {
        if (numbered) {
          if (number < -(1n << 63n) || number >= 1n << 63n) throw new UsageError("line number overflow");
          const label = number.toString();
          const pad = Math.max(0, width - label.length);
          const totalLen = label.length + pad + separator.length + record.length + 1;
          session.admitOutput(outUsed + totalLen);
          if (canBatch && totalLen <= outBuf.length) {
            if (outUsed + totalLen > outBuf.length) await flushOut();
            if (format === "ln") {
              for (let i = 0; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
              outBuf.fill(32, outUsed, outUsed + pad);
              outUsed += pad;
            } else if (format === "rz" && number < 0n) {
              outBuf[outUsed++] = 45;
              outBuf.fill(48, outUsed, outUsed + pad);
              outUsed += pad;
              for (let i = 1; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
            } else {
              outBuf.fill(format === "rz" ? 48 : 32, outUsed, outUsed + pad);
              outUsed += pad;
              for (let i = 0; i < label.length; i++) outBuf[outUsed++] = label.charCodeAt(i);
            }
            outBuf.set(separator, outUsed);
            outUsed += separator.length;
            outBuf.set(record, outUsed);
            outUsed += record.length;
            outBuf[outUsed++] = 10;
            if (!flushedFirst || outUsed >= 8192) await flushOut();
          } else {
            if (outUsed > 0) await flushOut();
            if (format === "ln") {
              await session.text(label);
              await padding(pad);
            } else if (format === "rz" && number < 0n) {
              await session.text("-");
              await padding(pad, 48);
              await session.text(label.slice(1));
            } else {
              await padding(pad, format === "rz" ? 48 : 32);
              await session.text(label);
            }
            await session.output(separator);
            await session.output(new Uint8Array(record));
            await session.text("\n");
          }
          number += increment;
        } else {
          const padLen = width + separator.length;
          const totalLen = padLen + record.length + 1;
          session.admitOutput(outUsed + totalLen);
          if (canBatch && totalLen <= outBuf.length) {
            if (outUsed + totalLen > outBuf.length) await flushOut();
            outBuf.fill(32, outUsed, outUsed + padLen);
            outUsed += padLen;
            outBuf.set(record, outUsed);
            outUsed += record.length;
            outBuf[outUsed++] = 10;
            if (!flushedFirst || outUsed >= 8192) await flushOut();
          } else {
            if (outUsed > 0) await flushOut();
            await padding(padLen);
            await session.output(new Uint8Array(record));
            await session.text("\n");
          }
        }
      }
    });
  });
}
