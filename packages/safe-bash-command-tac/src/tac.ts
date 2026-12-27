import { PagedStorage } from "@poe-code/safe-fs/storage";
import { bytesFrom } from "safe-bash-byte-engine";
import { FsError, getCommandArguments, type ByteSource, type CommandDefinition } from "safe-bash-contracts";
import { options, UsageError } from "safe-bash-io-engine/internal";
import { command, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { reverseEmacsSteps } from "safe-bash-regex-engine/bre-engine";
import { reverseFile } from "./reverse-file.js";
import { regexInput } from "./regex-input.js";
import { ExprMatchError, exprMatchCeilings } from "safe-bash-regex-engine/execution/protocol";

// These option names have distinct initials, so every nonempty prefix is unique.
const longOptions = Object.fromEntries(
  Object.entries({ before: "b", regex: "r", separator: "s" }).flatMap(([name, key]) =>
    Array.from({ length: name.length }, (_, index) => [name.slice(0, index + 1), key])),
);

export function createTacWithSettings(limits: StreamInspectionLimits): CommandDefinition {
  return command("tac", limits, async session => {
    const arguments_ = getCommandArguments(session.context);
    let separator: Uint8Array = bytesFrom("\n");
    const parsed = options(session.context.args, "brs:", longOptions, session.context.env.POSIXLY_CORRECT !== undefined, undefined, (key, index, offset) => {
      if (key === "s") {
        separator = arguments_.bytes(index)!.subarray(offset);
      }
    });
    if (!separator.length) {
      if (parsed.flags.has("r")) throw new UsageError("separator cannot be empty");
      separator = bytesFrom("\0");
    }
    const reversed = Uint8Array.from(separator).reverse();
    const prefix = new Uint32Array(reversed.length);
    for (let index = 1, matched = 0; index < reversed.length; index++) {
      const s1 = session.step();
      if (s1) await s1;
      while (matched && reversed[index] !== reversed[matched]) {
        matched = prefix[matched - 1]!;
        const s2 = session.step();
        if (s2) await s2;
      }
      if (reversed[index] === reversed[matched]) matched++;
      prefix[index] = matched;
    }
    const locale = (session.context.env.LC_ALL || session.context.env.LC_CTYPE || session.context.env.LANG || "C").toUpperCase().split("@")[0]!;
    const utf8 = locale.endsWith("UTF-8") || locale.endsWith("UTF8");
    let inputBytes = 0;
    const charge = (count: number): void => {
      inputBytes += count;
      session.check(inputBytes, limits.maxInputBytes, "input");
      session.context.inputBudget?.check(inputBytes);
    };
    const literal = async (blocks: ByteSource, remaining: bigint, stored?: { range(start: number, end: number): ByteSource; size: number }): Promise<void> => {
      const outChunkMax = Math.min(16384, limits.maxChunkBytes);
      const outBuf = new Uint8Array(outChunkMax);
      let outLen = 0;
      const emitSlice = (slice: Uint8Array): void | Promise<void> => {
        if (slice.length >= outChunkMax) {
          if (outLen > 0) return session.output(outBuf.subarray(0, outLen)).then(() => {
            outLen = 0;
            return session.output(slice);
          });
          return session.output(slice);
        }
        if (outLen + slice.length > outChunkMax) {
          return session.output(outBuf.subarray(0, outLen)).then(() => {
            outBuf.set(slice);
            outLen = slice.length;
          });
        }
        outBuf.set(slice, outLen);
        outLen += slice.length;
      };
      // Grow from the right so a record spanning many windows is copied only
      // geometrically, rather than concatenating the entire suffix each time.
      let record = stored ? undefined : new Uint8Array(Math.min(1024, limits.maxRecordBytes + separator.length));
      let end = stored?.size ?? 0;
      let size = 0, matched = 0;
      const before = parsed.flags.has("b");
      for await (const block of blocks) {
        for (let index = block.length - 1; index >= 0; index--) {
          const s1 = session.step();
          if (s1) await s1;
          if (record && size === record.length) {
            const grown = new Uint8Array(Math.min(record.length * 2, limits.maxRecordBytes + separator.length));
            grown.set(record, grown.length - size);
            record = grown;
          }
          size++;
          if (record) record[record.length - size] = block[index]!;
          while (matched && block[index] !== reversed[matched]) {
            matched = prefix[matched - 1]!;
            const s2 = session.step();
            if (s2) await s2;
          }
          if (block[index] === reversed[matched]) matched++;
          if (matched === reversed.length) {
            const retained = before ? 0 : separator.length;
            session.check(size - retained, limits.maxRecordBytes, "record");
            if (stored) {
              const boundary = end - size + retained;
              for await (const bytes of stored.range(boundary, end)) { const emitted = emitSlice(bytes); if (emitted) await emitted; }
              end = boundary;
            } else {
              const emitted = emitSlice(record!.subarray(record!.length - size + retained));
              if (emitted) await emitted;
            }
            size = retained;
            if (retained && record) record.set(separator, record.length - retained);
            matched = 0;
          }
          session.check(size - (before ? 0 : matched), limits.maxRecordBytes, "record");
        }
        remaining -= BigInt(block.length);
        // Admit completed records as a batch before the next snapshot window.
        // reverseFile then flushes the session buffer before reading again.
        if (!stored && remaining > 0n && outLen > 0) {
          await session.output(outBuf.subarray(0, outLen));
          outLen = 0;
        }
      }
      session.check(size, limits.maxRecordBytes, "record");
      if (stored) {
        for await (const bytes of stored.range(0, end)) { const emitted = emitSlice(bytes); if (emitted) await emitted; }
      } else {
        const emitted = emitSlice(record!.subarray(record!.length - size));
        if (emitted) await emitted;
      }
      if (outLen > 0) await session.output(outBuf.subarray(0, outLen));
    };
    await session.files(session.names(parsed.operands), async (source, name) => {
      if (!parsed.flags.has("r") && name !== "-" && await reverseFile(session, name, async (blocks, size) => {
        // Preserve whole-operand input admission before any reversed output.
        if (limits.maxInputBytes !== Infinity && size > BigInt(limits.maxInputBytes - inputBytes)) {
          throw new FsError("EFBIG", { message: "stream-inspection input limit exceeded" });
        }
        await literal(blocks, size);
      }, charge)) return;
      const storage = new PagedStorage({ ...session.context, signal: session.signal });
      try {
        const start = storage.allocate(0);
        let size = 0;
        let asciiPrefix = 0;
        for await (const chunk of source) {
          charge(chunk.length);
          if (utf8 && parsed.flags.has("r") && asciiPrefix === size) for (const byte of chunk) {
            const step = session.step();
            if (step) await step;
            if (byte >= 0x80) break;
            asciiPrefix++;
          }
          await storage.append(chunk);
          size += chunk.length;
        }
        const range = async function* (begin: number, end: number): ByteSource {
          for (let offset = begin; offset < end;) {
            await session.step();
            const bytes = await storage.read(start + offset, Math.min(16384, end - offset));
            offset += bytes.length;
            yield bytes;
          }
        };
        let end = size;
        if (parsed.flags.has("r")) {
          const matches = reverseEmacsSteps({ kind: "bre-search", pattern: separator, profile: utf8 ? "utf8-scalar" : "byte",
            collate: session.context.env.LC_ALL || session.context.env.LC_COLLATE || session.context.env.LANG || "C", limits: {
            ...exprMatchCeilings, maxSubjectBytes: limits.maxInputBytes, maxSteps: Math.min(limits.maxSteps, exprMatchCeilings.maxSteps),
          } }, await regexInput(session, storage, start, size, utf8, asciiPrefix));
          try {
            for (const match of matches) {
              // Observe the started read before step can throw or yield; keep its error
              // behind the work check, then propagate it by awaiting the original.
              if (match instanceof Promise) void match.catch(() => {});
              const s = session.step();
              if (s) await s;
              if (match instanceof Promise) { await match; continue; }
              if (!match) continue;
              const boundary = parsed.flags.has("b") ? match.start : match.end;
              session.check(end - boundary, limits.maxRecordBytes, "record");
              for await (const bytes of range(boundary, end)) await session.output(bytes);
              end = boundary;
            }
          } catch (error) {
            if (error instanceof ExprMatchError) {
              if (error.category === "limit") throw new FsError("EFBIG", { message: error.message });
              throw new UsageError(error.message);
            }
            throw error;
          }
          session.check(end, limits.maxRecordBytes, "record");
          for await (const bytes of range(0, end)) await session.output(bytes);
          return;
        }
        await literal((async function* () {
          for (let position = size; position > 0;) {
            await session.step();
            const length = Math.min(16384, position);
            position -= length;
            yield await storage.read(start + position, length);
          }
        })(), BigInt(size), { range, size });
      } finally { await storage.close(); }
    });
  });
}
