import { BytePath } from "@poe-code/safe-fs/contracts";
import { readFuseFileStream, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { concatBytes } from "safe-bash-byte-engine";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FsError, getCommandArguments, shellValueByteLength, readBytes, writeBytes, shellValueBytes, shellValueText, type ShellValue, type ByteSource, type CommandContext, type CommandDefinition, type CommandHandler } from "safe-bash-contracts";
import { diagnostic, pathOf } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";

export interface TableTextLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxRecordBytes: number;
  readonly maxChunkBytes: number;
  readonly maxGroupBytes: number;
  readonly maxGroupRecords: number;
  readonly maxFields: number;
  readonly maxFiles: number;
  readonly maxSteps: number;
  readonly maxArgumentBytes: number;
}

export interface TableTextCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<TableTextLimits>;
}

export const empty = new Uint8Array();
export const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

export function settings(options: TableTextCommandsOptions): TableTextLimits {
  const limits: TableTextLimits = {
    maxInputBytes: Infinity, maxOutputBytes: Infinity,
    maxRecordBytes: Infinity, maxChunkBytes: Infinity,
    maxGroupBytes: Infinity, maxGroupRecords: Infinity,
    maxFields: Infinity, maxFiles: Infinity, maxSteps: Infinity, maxArgumentBytes: Infinity,
    ...options.limits,
  };
  for (const [name, value] of Object.entries(limits)) {
    if ((value !== Infinity && !Number.isSafeInteger(value)) || value < 1) throw new RangeError(`Invalid table-text limit: ${name}`);
  }
  return limits;
}

export function fail(message: string): never { throw new FsError("EINVAL", { message }); }

export function command(name: string, limits: TableTextLimits, handler: (context: CommandContext, budget: Budget) => ReturnType<CommandHandler>): CommandDefinition {
  return { name, async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    let budget: Budget | undefined;
    try {
      budget = new Budget(context, limits);
      const info = gnuInformationSync(name, context.args, false, context.env.POSIXLY_CORRECT !== undefined, context.argumentValues);
      if (info !== undefined) {
        await budget.output([encode(info)]);
        await budget.flushOutput();
        return { exitCode: 0 };
      }
      const result = await handler(context, budget);
      await budget.flushOutput();
      return result;
    }
    catch (error) {
      let failure = error;
      try {
        if (budget?.hasPendingOutput()) await budget.flushOutput();
      } catch (flushError) { failure = flushError; }
      if (budget?.executionFailure) throw budget.executionFailure.reason;
      context.signal.throwIfAborted();
      await diagnostic(context, failure);
      return { exitCode: 1 };
    } finally { budget?.dispose(); }
  } };
}

export function compare(left: Uint8Array, right: Uint8Array, fold: boolean | Uint8Array = false): number {
  for (let offset = 0; offset < Math.min(left.length, right.length); offset++) {
    let first = left[offset]!, second = right[offset]!;
    if (typeof fold !== "boolean") {
      first = fold[first]!;
      second = fold[second]!;
    } else if (fold) {
      if (first >= 65 && first <= 90) first += 32;
      if (second >= 65 && second <= 90) second += 32;
    }
    if (first !== second) return first - second;
  }
  return left.length - right.length;
}

export class Budget {
  private inputBytes = 0;
  private outputBytes = 0;
  steps = 0;
  executionFailure: { readonly reason: unknown } | undefined;
  constructor(readonly context: CommandContext, readonly limits: TableTextLimits, outputChunkBytes = 16384) {
    this.check(getCommandArguments(context).values.reduce((size, value) => size + shellValueByteLength(value), 0), limits.maxArgumentBytes, "argument");
    this.outBuf = this.allocate(outputChunkBytes);
  }
  private readonly storage = new Map<ArrayBufferLike, { references: number; release: () => void }>();
  allocate(size: number): Uint8Array {
    const release = this.context.memoryBudget?.reserve(size);
    try {
      const bytes = new Uint8Array(size);
      if (release) this.storage.set(bytes.buffer, { references: 1, release });
      return bytes;
    } catch (error) { release?.(); throw error; }
  }
  copy(parts: readonly Uint8Array[], size: number): Uint8Array {
    const bytes = this.allocate(size);
    try {
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.length; }
      return bytes;
    } catch (error) { this.releaseBytes(bytes); throw error; }
  }
  /** Retain a row or field sharing engine-owned backing storage. */
  retainBytes(bytes: Uint8Array): Uint8Array {
    const storage = this.storage.get(bytes.buffer);
    if (storage) storage.references++;
    return bytes;
  }
  /** Release one owner after its last use, including any subarrays. */
  releaseBytes(bytes: Uint8Array): void {
    const storage = this.storage.get(bytes.buffer);
    if (storage && --storage.references === 0) {
      this.storage.delete(bytes.buffer);
      storage.release();
    }
  }
  dispose(): void {
    this.outBuf = empty;
    this.outUsed = 0;
    for (const storage of this.storage.values()) storage.release();
    this.storage.clear();
  }
  check(value: number | bigint, maximum: number, label: string): void {
    if (value > maximum) throw new FsError("EFBIG", { message: `table-text ${label} limit exceeded` });
  }
  private checkExecution(): void {
    if (this.executionFailure) throw this.executionFailure.reason;
    this.context.signal.throwIfAborted();
    try { this.context.checkBudget?.(); }
    catch (reason) {
      this.executionFailure = { reason };
      throw reason;
    }
  }
  step(): void | Promise<void> {
    this.checkExecution();
    this.check(++this.steps, this.limits.maxSteps, "step");
    if (this.steps % 1024 !== 0) return;
    // A work quantum must allow host cancellation even when the clock is frozen.
    return yieldTurn(this.context.signal).then(() => {
      this.checkExecution();
    });
  }
  input(size: number): void {
    this.check(size, this.limits.maxChunkBytes, "chunk");
    this.inputBytes += size;
    this.context.inputBudget?.check(this.inputBytes);
    this.check(this.inputBytes, this.limits.maxInputBytes, "input");
  }
  admitOutput(size: bigint): void {
    this.check(BigInt(this.outputBytes) + size, this.limits.maxOutputBytes, "output");
  }
  private outBuf: Uint8Array;
  private outUsed = 0;
  private firstFlushed = false;
  hasPendingOutput(): boolean { return this.outUsed > 0; }
  async flushOutput(): Promise<void> {
    if (this.outUsed === 0) return;
    this.checkExecution();
    this.firstFlushed = true;
    const used = this.outUsed;
    this.outUsed = 0;
    const slice = this.copy([this.outBuf.subarray(0, used)], used);
    try { await writeBytes(this.context.stdout, slice, this.context.signal); }
    finally { this.releaseBytes(slice); }
  }
  output(parts: readonly Uint8Array[]): void | Promise<void> {
    const step = this.step();
    let totalLen = 0;
    try {
      for (let i = 0; i < parts.length; i++) {
        totalLen += parts[i]!.length;
      }
      this.outputBytes += totalLen;
      this.check(this.outputBytes, this.limits.maxOutputBytes, "output");
    } catch (error) {
      // Admission can fail before outputSlow takes ownership of the pending yield.
      void step?.catch(() => {});
      throw error;
    }
    if (!step && totalLen === 0) return;
    if (!step && this.firstFlushed && this.outUsed + totalLen <= this.outBuf.length) {
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (part.length) {
          this.outBuf.set(part, this.outUsed);
          this.outUsed += part.length;
        }
      }
      return;
    }
    return this.outputSlow(parts, totalLen, step);
  }
  private async outputSlow(parts: readonly Uint8Array[], totalLen: number, step: void | Promise<void>): Promise<void> {
    if (step) await step;
    if (totalLen === 0) return;
    if (!this.firstFlushed) {
      this.firstFlushed = true;
      if (totalLen <= this.outBuf.length) {
        const combined = this.copy(parts, totalLen);
        try { await writeBytes(this.context.stdout, combined, this.context.signal); }
        finally { this.releaseBytes(combined); }
        return;
      }
      for (const part of parts) if (part.length) await writeBytes(this.context.stdout, part, this.context.signal);
      return;
    }
    if (this.outUsed + totalLen > this.outBuf.length) {
      await this.flushOutput();
    }
    if (totalLen <= this.outBuf.length) {
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (part.length) {
          this.outBuf.set(part, this.outUsed);
          this.outUsed += part.length;
        }
      }
      return;
    }
    for (const part of parts) if (part.length) await writeBytes(this.context.stdout, part, this.context.signal);
  }
}

export class RecordReader {
  private chunk: Uint8Array = empty;
  private offset = 0;
  private done = false;
  private closed = false;
  private iterator: AsyncGenerator<Uint8Array>;
  constructor(source: ByteSource, readonly separator: number, readonly budget: Budget, private readonly signal: AbortSignal, private readonly onReadError?: (error: unknown) => void) {
    this.iterator = readBytes(source, signal);
  }
  next(): Uint8Array | undefined | Promise<Uint8Array | undefined> {
    if (!this.done && this.offset < this.chunk.length) {
      const end = this.chunk.indexOf(this.separator, this.offset);
      if (end >= 0) {
        const step = this.budget.step();
        if (!step) {
          const fragment = this.chunk.subarray(this.offset, end);
          this.budget.check(fragment.length, this.budget.limits.maxRecordBytes, "record");
          this.offset = end + 1;
          return this.budget.retainBytes(fragment);
        }
        return this.nextSlow(step);
      }
    }
    return this.nextSlow();
  }
  private async nextSlow(firstStep?: Promise<void>): Promise<Uint8Array | undefined> {
    if (firstStep) await firstStep;
    let parts: Uint8Array[] | undefined;
    let size = 0;
    let skipFirstStep = Boolean(firstStep);
    try {
      while (!this.done) {
        if (skipFirstStep) {
          skipFirstStep = false;
        } else {
          const step = this.budget.step();
          if (step) await step;
        }
        if (this.offset === this.chunk.length) {
          if (this.budget.hasPendingOutput()) await this.budget.flushOutput();
          this.budget.releaseBytes(this.chunk);
          this.chunk = empty;
          let result: IteratorResult<Uint8Array>;
          try { result = await this.iterator.next(); }
          catch (error) {
            this.signal.throwIfAborted();
            if (!this.onReadError) throw error;
            this.onReadError(error);
            this.done = true;
            this.chunk = empty;
            break;
          }
          if (result.done) { this.done = true; this.chunk = empty; break; }
          this.budget.input(result.value.length);
          this.chunk = this.budget.copy([result.value], result.value.length);
          this.offset = 0;
          if (!this.chunk.length) continue;
        }
        const end = this.chunk.indexOf(this.separator, this.offset);
        const stop = end < 0 ? this.chunk.length : end;
        const fragment = this.chunk.subarray(this.offset, stop);
        size += fragment.length;
        this.budget.check(size, this.budget.limits.maxRecordBytes, "record");
        this.offset = stop + (end < 0 ? 0 : 1);
        if (end >= 0) {
          if (!parts) return this.budget.retainBytes(fragment);
          if (fragment.length) parts.push(this.budget.retainBytes(fragment));
          return parts.length === 1 && parts[0]!.byteLength === parts[0]!.buffer.byteLength
            ? this.budget.retainBytes(parts[0]!)
            : this.budget.copy(parts, size);
        }
        if (fragment.length) (parts ??= []).push(this.budget.retainBytes(fragment));
      }
      if (!size || !parts) return undefined;
      return parts.length === 1 ? this.budget.retainBytes(parts[0]!) : this.budget.copy(parts, size);
    } finally {
      for (const part of parts ?? []) this.budget.releaseBytes(part);
    }
  }
  async closeOperand(name: string): Promise<void> {
    this.budget.context.signal.throwIfAborted();
    if (this.closed) throw new PublicDiagnostic(`${name}: Bad file descriptor`);
    await this.close();
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { await this.iterator.return(undefined); }
    finally { this.budget.releaseBytes(this.chunk); this.chunk = empty; }
  }
}

export class Inputs {
  private controller = new AbortController();
  private readers: RecordReader[] = [];
  private stdin: RecordReader | undefined;
  readonly signal: AbortSignal;
  constructor(readonly context: CommandContext, readonly budget: Budget, readonly separator: number, private readonly onReadError?: (error: unknown, file: ShellValue) => void) {
    this.signal = AbortSignal.any([context.signal, this.controller.signal]);
  }
  async open(file: ShellValue): Promise<RecordReader> {
    this.signal.throwIfAborted();
    const name = shellValueText(file);
    if (name === "-" && this.stdin) return this.stdin;
    this.budget.check(this.readers.length + 1, this.budget.limits.maxFiles, "file");
    let source: ByteSource;
    if (name === "-") source = this.context.stdin;
    else {
      let path: string | BytePath = pathOf(this.context, name);
      if (typeof file !== "string") {
        const bytes = shellValueBytes(file);
        const prefix = bytes[0] === 47 ? empty : encode(this.context.cwd.endsWith("/") ? this.context.cwd : `${this.context.cwd}/`);
        path = new BytePath(concatBytes([prefix, bytes], prefix.length + bytes.length));
      }
      const stat = await statFusePath(this.context.fs, path, { signal: this.signal });
      if (stat.type === "directory") throw new FsError("EISDIR", { path: typeof path === "string" ? path : name });
      source = readFuseFileStream(this.context.fs, path, { signal: this.signal, chunkSize: Math.min(65536, this.budget.limits.maxChunkBytes) });
    }
    const reader = new RecordReader(source, this.separator, this.budget, this.signal,
      this.onReadError && (error => this.onReadError!(error, file)));
    this.readers.push(reader);
    if (name === "-") this.stdin = reader;
    return reader;
  }
  async close(): Promise<void> {
    try {
      if (!this.signal.aborted && this.budget.hasPendingOutput()) await this.budget.flushOutput();
    } finally {
      this.controller.abort(new FsError("EPIPE", { message: "table-text input transfer ended" }));
      await Promise.all(this.readers.map(reader => reader.close()));
    }
  }
}

export function argument(args: readonly string[], index: number, attached: string | undefined, option: string): [string, number] {
  if (attached !== undefined) return [attached, index];
  const value = args[index + 1];
  if (value === undefined) fail(`option ${option} requires an argument`);
  return [value, index + 1];
}

export type OrderMode = "default" | "check" | "none";

export class OrderCheck {
  private unpaired = false;
  failed = false;
  private warned = new Set<number>();
  private descending = new Set<number>();
  constructor(readonly mode: OrderMode, readonly context: CommandContext, readonly budget: Budget, private readonly compareRecords = compare) {}
  async markUnpaired(): Promise<void> {
    this.unpaired = true;
  }
  check(previous: Uint8Array | undefined, next: Uint8Array | undefined, file: number, fold = false): void | Promise<void> {
    if (this.mode === "none" || this.warned.has(file)) return;
    // EOF rechecks the last transition after an unpaired row may have enabled
    // default checking. Retain the comparison result, not the input records.
    const disordered = next === undefined ? this.descending.has(file)
      : previous !== undefined && this.compareRecords(previous, next, fold) > 0;
    if (next !== undefined && disordered) this.descending.add(file);
    else this.descending.delete(file);
    if (disordered && (this.mode === "check" || this.unpaired)) return this.report(file);
  }
  private async report(file: number): Promise<void> {
    const message = `file ${file} is not in sorted order`;
    if (this.mode === "check") throw new PublicDiagnostic(message);
    this.warned.add(file); this.failed = true;
    if (this.budget.hasPendingOutput()) await this.budget.flushOutput();
    await diagnostic(this.context, new PublicDiagnostic(message));
  }
  async finish(): Promise<void> {
    if (this.failed) {
      if (this.budget.hasPendingOutput()) await this.budget.flushOutput();
      await diagnostic(this.context, new PublicDiagnostic("input is not in sorted order"));
    }
  }
}
