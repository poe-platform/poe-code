import { resolveFoldLocale } from "./column.js";
import { foldLineBytes } from "./contracts.js";
import { decodeFoldUnit, portableWidth, type FoldUnit } from "./index.js";
import type { CommandDefinition } from "safe-bash-contracts";
import { parseFoldArgumentSteps } from "./arguments.js";
import { command, InputFailure, RecordBuffer, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";

export function createFoldCommand(limits: StreamInspectionLimits): CommandDefinition {
  return command("fold", limits, async session => {
    const parser = parseFoldArgumentSteps(session.context.args, { argumentBytes: limits.maxArgumentBytes }, session.context.env.POSIXLY_CORRECT !== undefined, session.context.env);
    let next = parser.next();
    while (!next.done) {
      const step = session.step(next.value);
      if (step) await step;
      next = parser.next();
    }
    const parsed = next.value;
    if (parsed.information !== undefined) {
      await session.output(new TextEncoder().encode(parsed.information));
      return;
    }
    const { width, mode } = parsed;
    const utf8 = resolveFoldLocale(session.context.env) !== "C";
    const blank = (cp: number): boolean => cp === 9 || cp === 32 || (utf8 && (cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a && cp !== 0x2007) || cp === 0x205f || cp === 0x3000));
    let lastWidth = 0;
    const adjust = (column: number, cp: number, length: number, valid: boolean): number => {
      if (mode === "bytes") return column + length;
      if (cp === 8) return Math.max(0, column - lastWidth);
      if (cp === 13) return 0;
      if (cp === 9) return column + 8 - column % 8;
      const cells = mode === "characters" || (cp >= 32 && cp < 127) ? 1 : valid && (utf8 || cp === 0) ? portableWidth(cp) : 1;
      lastWidth = cells < 0 ? 1 : cells;
      return column + lastWidth;
    };
    await session.files(session.names(parsed.files), async source => {
      const record = new RecordBuffer(session);
      const outMax = Math.min(16384, limits.maxChunkBytes);
      const outBuf = new Uint8Array(outMax);
      let outLen = 0;
      const flushOut = async (): Promise<void> => {
        if (outLen > 0) {
          const slice = outBuf.subarray(0, outLen);
          outLen = 0;
          await session.output(slice);
        }
      };
      const emitLine = async (line: Uint8Array): Promise<void> => {
        const needed = line.length + 1;
        if (needed >= outMax) {
          await flushOut();
          await session.output(line);
          await session.output(Uint8Array.of(10));
          return;
        }
        if (outLen + needed > outMax) await flushOut();
        outBuf.set(line, outLen);
        outLen += line.length;
        outBuf[outLen++] = 10;
      };
      let column = 0, lastBlank = -1;
      const hasSpaces = parsed.spaces;
      const processUnit = async (unit: FoldUnit, bytes: readonly number[], byteOffset = 0, byteLen = bytes.length): Promise<void> => {
        if (unit.cp === 10) {
          await emitLine(record.view());
          record.clear(); column = 0; lastBlank = -1; return;
        }
        while (adjust(column, unit.cp, unit.length, unit.valid) > width && record.size) {
          const boundary = hasSpaces && lastBlank >= 0 ? lastBlank + 1 : record.size;
          await emitLine(record.view().subarray(0, boundary));
          record.drop(boundary); column = 0; lastBlank = -1;
          const retained = record.view();
          for (let offset = 0; offset < retained.length;) {
            const first = retained[offset]!;
            if (!utf8 || first < 128) {
              const s = session.step(1);
              if (s) await s;
              // mcel remainder scans represent malformed bytes with code point zero.
              column = adjust(column, first < 128 ? first : 0, 1, true);
              offset++;
              if (first === 32 || first === 9) lastBlank = offset - 1;
              continue;
            }
            const glyph = decodeFoldUnit(retained, offset, retained.length - offset, true)!;
            const s = session.step(glyph.length);
            if (s) await s;
            column = adjust(column, glyph.valid ? glyph.cp : 0, glyph.length, true);
            offset += glyph.length;
            if (glyph.valid && blank(glyph.cp)) lastBlank = offset - 1;
          }
        }
        column = adjust(column, unit.cp, unit.length, unit.valid);
        if (record.size + unit.length >= foldLineBytes) {
          await flushOut();
          await session.output(record.view());
          record.clear(); lastBlank = -1;
        }
        for (let i = 0; i < byteLen; i++) record.push(bytes[byteOffset + i]!);
        if (unit.valid && blank(unit.cp)) lastBlank = record.size - 1;
      };
      const pending: number[] = [];
      const drain = (eof: boolean): void | Promise<void> => {
        while (pending.length) {
          const unit = utf8 ? decodeFoldUnit(pending, 0, pending.length, eof)
            : { cp: pending[0]!, length: 1, valid: true };
          if (!unit) return;
          const unitBytes = pending.splice(0, unit.length);
          if (unit.cp !== 10) {
            const nextColumn = adjust(column, unit.cp, unit.length, unit.valid);
            if ((nextColumn <= width || !record.size) && record.size + unit.length < foldLineBytes) {
              column = nextColumn;
              for (const byte of unitBytes) record.push(byte);
              if (unit.valid && blank(unit.cp)) lastBlank = record.size - 1;
              continue;
            }
          }
          return processUnit(unit, unitBytes, 0, unitBytes.length).then(() => drain(eof));
        }
      };
      let inputFailure: InputFailure | undefined;
      try {
        for await (const chunk of source) {
          for (let i = 0; i < chunk.length; i++) {
            const byte = chunk[i]!;
            const s = session.step();
            if (s) await s;
            if (!utf8 || (pending.length === 0 && byte < 128)) {
              if (byte !== 10) {
                const nextCol = adjust(column, byte, 1, true);
                if ((nextCol <= width || !record.size) && record.size + 1 < foldLineBytes) {
                  column = nextCol;
                  record.push(byte);
                  if (byte === 32 || byte === 9) lastBlank = record.size - 1;
                  continue;
                }
              }
              await processUnit({ cp: byte, length: 1, valid: true }, chunk as unknown as readonly number[], i, 1);
            } else {
              pending.push(byte);
              const draining = drain(false);
              if (draining) await draining;
            }
          }
          await flushOut();
        }
      } catch (error) {
        session.signal.throwIfAborted();
        if (!(error instanceof InputFailure)) throw error;
        inputFailure = error;
      }
      await drain(true);
      await flushOut();
      await session.output(record.view());
      if (inputFailure) {
        await session.buffered.flush();
        throw inputFailure;
      }
    });
  });
}
