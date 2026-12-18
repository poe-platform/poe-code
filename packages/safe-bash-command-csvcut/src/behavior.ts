import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import {
  CsvBudget, CsvError, CsvParser, formatCsvCell, generatedHeaders, resolveColumns, serializeRow,
  type CsvCell, type CsvDialect, type CsvLimits, type CsvRow, type CsvSelection
} from "safe-bash-csv-engine";
import type { CsvcutByteSource } from "./engine.js";

export interface CsvcutOptions extends CsvSelection {
  readonly headerless?: boolean;
  readonly names?: boolean;
  readonly deleteEmptyRows?: boolean;
  readonly lineNumbers?: boolean;
  readonly addBom?: boolean;
  readonly dialect?: CsvDialect;
}
export interface CsvcutRunOptions {
  readonly signal: AbortSignal;
  readonly limits?: Partial<CsvLimits>;
  /** Optional shared invocation ledger. Caller owns disposal; signal must match. */
  readonly budget?: CsvBudget;
  /** Register before acquiring input. The caller awaits cleanup on cancellation. */
  readonly registerCleanup?: (cleanup: () => Promise<void>) => void;
}
const bytePrototype = Object.getPrototypeOf(Uint8Array.prototype);
const kindOf = Object.getOwnPropertyDescriptor(bytePrototype, Symbol.toStringTag)!.get!;
const extent = Object.getOwnPropertyDescriptor(bytePrototype, "byteLength")!.get!;
const bufferOf = Object.getOwnPropertyDescriptor(bytePrototype, "buffer")!.get!;
const offsetOf = Object.getOwnPropertyDescriptor(bytePrototype, "byteOffset")!.get!;
const sharedEncoder = new TextEncoder();

async function finishInput(retire: () => Promise<void>, failed: boolean): Promise<void> {
  try { await retire(); }
  catch (error) { if (!failed) throw error; }
}

/** Bounded, incremental projection. Complete rows are emitted as they arrive;
 * names reads only the header. No width enforcement or table inference.
 * The permissive reader is a versioned candidate, not complete Python parity.
 */
export function cutCsv(
  source: CsvcutByteSource,
  options: CsvcutOptions,
  configuration: CsvcutRunOptions
): AsyncGenerator<Uint8Array, void, unknown> {
  const supplied = Object.freeze({ ...options, dialect: Object.freeze({ ...options.dialect }) });
  const limits = Object.freeze({ ...configuration.limits });
  const parent = configuration.signal;
  const sharedBudget = configuration.budget;
  const controller = new AbortController();
  const signal = controller.signal;
  inheritYieldCheckpoint(parent, signal);
  let accepting = true;
  let producer: AsyncIterator<Uint8Array> | undefined;
  let retirement: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const abort = (): void => controller.abort(parent.reason);
  const retire = (): Promise<void> => retirement ??= Promise.resolve().then(async () => { await producer?.return?.(); });
  const stream = (async function* (): AsyncGenerator<Uint8Array, void, unknown> {
    parent.throwIfAborted();
    if (!accepting) throw new CsvError("INPUT", "csvcut invocation closed");
    parent.addEventListener("abort", abort, { once: true });
    if (parent.aborted) abort();
    let budget: CsvBudget | undefined;
    let parser: CsvParser | undefined;
    let failed = false;
    try {
      if (sharedBudget && (sharedBudget.signal !== parent || configuration.limits !== undefined))
        throw new CsvError("ARGUMENT", "Shared budget requires the same signal and no separate limits");
      const b = budget = sharedBudget ?? new CsvBudget(limits, signal);
      const encode = (text: string): Uint8Array => {
        b.charge("work", text.length);
        let length = 0;
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          if (code <= 0x7f) length += 1;
          else if (code <= 0x7ff) length += 2;
          else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const low = text.charCodeAt(i + 1);
            if (low >= 0xdc00 && low <= 0xdfff) { length += 4; i++; }
            else length += 3;
          } else length += 3;
        }
        b.charge("outputBytes", length);
        b.charge("retainedBytes", length + 32);
        return sharedEncoder.encode(text);
      };
      for (const value of [...Object.values(supplied), ...Object.values(supplied.dialect)]) {
        if (typeof value !== "string") continue;
        b.charge("argumentBytes", value.length * 3);
        b.text(value);
        b.charge("work", value.length);
      }
      // An explicit BOM precedes even header and selector validation.
      if (supplied.addBom) yield encode("\ufeff");
      if (supplied.names && supplied.headerless)
        throw new CsvError("INPUT", "RequiredHeaderError: You cannot use --no-header-row with the -n or --names options.");
      const dialect: CsvDialect = { ...supplied.dialect, profile: supplied.dialect.profile ?? "utf8-sig-permissive-v1" };
      if (Number.isSafeInteger(dialect.skipLines) && dialect.skipLines! < 0) dialect.skipLines = 0;
      parser = new CsvParser(dialect, b);
      const utf8 = dialect.encoding === undefined || dialect.encoding === "utf-8" || dialect.encoding === "utf-8-sig";
      const records = (async function* (): AsyncGenerator<CsvRow, undefined> {
        producer = source(signal)[Symbol.asyncIterator]();
        const next = producer.next;
        while (true) {
          signal.throwIfAborted();
          b.charge("work", 1);
          await b.checkpoint();
          const chunk = await next.call(producer);
          signal.throwIfAborted();
          if (chunk.done) {
            const tail = parser!.end();
            await retire();
            yield* tail;
            return;
          }
          let length: number;
          let bytes: Uint8Array;
          b.charge("retainedBytes", 32);
          try {
            if (kindOf.call(chunk.value) !== "Uint8Array")
              throw new CsvError("INPUT", "Invalid CSV byte chunk");
            length = extent.call(chunk.value) as number;
            // Borrow storage only until the next producer read; never consult
            // producer-controlled properties or copy the complete input chunk.
            bytes = new Uint8Array(
              bufferOf.call(chunk.value) as ArrayBuffer,
              offsetOf.call(chunk.value) as number,
              length
            );
          } catch {
            throw new CsvError("INPUT", "Invalid CSV byte chunk");
          }
          if (length > b.remaining("inputBytes"))
            throw new CsvError("LIMIT", "inputBytes limit exceeded");
          for (let offset = 0; offset < length;) {
            if (offset === 0) {
              await yieldTurn(signal);
              signal.throwIfAborted();
            }
            // UTF-8 line boundaries cannot split a scalar. Bound each scan and
            // stop before the next line so its errors cannot swallow this row.
            // Other codecs and names mode advance one byte at a time.
            let end = offset + 1;
            if (utf8 && !supplied.names) {
              const limit = Math.min(offset + 4096, length);
              while (end < limit && bytes[end - 1] !== 10 && bytes[end - 1] !== 13) end++;
              b.charge("work", end - offset);
            }
            const rows = parser!.push(bytes.subarray(offset, end));
            offset = end;
            await b.checkpoint();
            for (const row of rows) {
              b.charge("work", 1);
              await b.checkpoint();
              if (supplied.names) {
                b.charge("inputBytes", length - offset);
                await retire();
                yield row;
                return;
              }
              yield row;
            }
          }
        }
      })();
      const first: CsvRow | undefined = (await records.next()).value;
      if (supplied.names && !first) throw new CsvError("INPUT", "StopIteration: ");
      b.charge("retainedBytes", (first?.cells.length ?? 0) * 8);
      const headers = supplied.headerless ? generatedHeaders(first?.cells.length ?? 0, b) :
        first?.cells.map(cell => formatCsvCell(cell, b)) ?? [];
      if (supplied.names) {
        for (let i = 0; i < headers.length; i++) {
          await b.checkpoint();
          b.charge("work", headers[i]!.length + 1);
          b.charge("retainedBytes", headers[i]!.length * 2 + 64);
          yield encode(`${String(i + (supplied.zero ? 0 : 1)).padStart(3, " ")}: ${headers[i]}\n`);
        }
      } else {
        const columns = headers.length ? resolveColumns(supplied, headers, b) : [];
        const project = (cells: readonly CsvCell[]): CsvCell[] => {
          const projected: CsvCell[] = [];
          for (const index of columns) {
            b.charge("scannedCells", 1);
            b.charge("work", 1);
            b.charge("retainedBytes", 8);
            projected.push(cells[index] ?? "");
          }
          return projected;
        };
        const heading = project(headers);
        if (supplied.lineNumbers) { b.charge("retainedBytes", 32); heading.unshift("line_number"); }
        yield encode(serializeRow(heading, b));
        let number = 0;
        let row = supplied.headerless ? first : (await records.next()).value;
        while (row) {
          await b.checkpoint();
          signal.throwIfAborted();
          b.charge("work", 1);
          const cells = project(row.cells);
          let empty = true;
          for (const cell of cells) { b.charge("work", 1); if (cell !== "" && cell !== 0) empty = false; }
          if (!supplied.deleteEmptyRows || !empty) {
            if (supplied.lineNumbers) { b.charge("retainedBytes", 64); cells.unshift(String(++number)); }
            yield encode(serializeRow(cells, b));
          }
          row = (await records.next()).value;
        }
      }
    } catch (error) {
      failed = true;
      signal.throwIfAborted();
      throw error;
    } finally {
      try { await finishInput(retire, failed); }
      finally {
        accepting = false;
        parser?.dispose();
        if (!sharedBudget) budget?.dispose();
        parent.removeEventListener("abort", abort);
      }
    }
  })();
  configuration.registerCleanup?.(() => {
    if (closing) return closing;
    accepting = false;
    controller.abort(new CsvError("INPUT", "csvcut invocation closed"));
    closing = Promise.resolve().then(async () => { await stream.return(); });
    return closing;
  });
  return stream;
}
