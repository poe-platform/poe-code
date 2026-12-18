import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { bytesFrom, concatBytes, utf8ByteLength } from "safe-bash-byte-engine";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { escapeText } from "safe-bash-contracts/escaping";
import { FsError, writeBytes, type ByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { Budget, Inputs, type RecordReader } from "safe-bash-table-text-engine/table-text/internal";
import { readerSettings, type ColumnLimits } from "./options.js";

export function diagnostics(context: CommandContext, maximum: number): (error: unknown) => Promise<void> {
  let remaining = maximum;
  return async error => {
    context.signal.throwIfAborted();
    if (!remaining) return;
    const message = publicDiagnosticMessage(error, context.onInternalError);
    const prefix = "column: ", marker = "...[diagnostic truncated]\n";
    const candidate = prefix + escapeText(message.slice(0, remaining), "diagnostic") + "\n";
    let bytes = bytesFrom(candidate);
    if (message.length > remaining || bytes.length > remaining) {
      const suffix = bytesFrom(marker.slice(0, remaining));
      let end = Math.min(bytes.length, remaining - suffix.length);
      while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
      bytes = concatBytes([bytes.subarray(0, end), suffix]);
    }
    remaining -= bytes.length;
    await writeBytes(context.stderr, bytes, context.signal);
  };
}

export class ColumnBudget extends Budget {
  static readonly outputChunkBytes = 8192;
  batchOutput = false;
  private batchBytes = 0;
  private workUsed = 0;
  private untilYield = 2048;
  private emittedBytes = 0;
  private retainedBytes = 0;
  private projectedBytes = 0;
  constructor(context: CommandContext, readonly columnLimits: ColumnLimits) {
    super(context, readerSettings(columnLimits), ColumnBudget.outputChunkBytes);

  }
  override check(value: number, maximum: number, label: string): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
      throw new FsError("EFBIG", { message: `column ${label} limit exceeded` });
    }
  }
  override step(): void | Promise<void> { return this.work(1); }
  retain(length: number): void {
    // Charge strings, tab/control escape expansion, and field/cell bookkeeping
    // before slicing input or constructing display cells. This is a logical
    // retention budget, not an engine-specific heap measurement.
    const size = 64 + length * 16;
    this.check(size, this.columnLimits.maxRetainedBytes - this.retainedBytes, "retention");
    this.retainedBytes += size;
  }
  project(size: number): void {
    this.check(size, this.columnLimits.maxOutputBytes - this.projectedBytes, "output projection");
    this.projectedBytes += size;
  }
  private checkWorkBudget(): void {
    if (this.executionFailure) throw this.executionFailure.reason;
    this.context.signal.throwIfAborted();
    try { this.context.checkBudget?.(); }
    catch (reason) {
      this.executionFailure = { reason };
      throw reason;
    }
  }
  work(amount: number): void | Promise<void> {
    this.checkWorkBudget();
    this.check(amount, this.columnLimits.maxSteps - this.workUsed, "work");
    this.workUsed += amount;
    this.untilYield -= amount;
    if (this.untilYield > 0) return;
    this.untilYield = 2048;
    // A work quantum must allow host cancellation even when the clock is frozen.
    return yieldTurn(this.context.signal).then(() => {
      this.checkWorkBudget();
    });
  }
  async text(value: string): Promise<void> {
    this.check(value.length, this.columnLimits.maxOutputBytes - this.emittedBytes, "output");
    const size = utf8ByteLength(value);
    this.check(size, this.columnLimits.maxOutputBytes - this.emittedBytes, "output");
    const bytes = bytesFrom(value);
    if (!size) await this.output([]);
    for (let offset = 0; offset < size; offset += ColumnBudget.outputChunkBytes) {
      await this.chunk(bytes.subarray(offset, offset + ColumnBudget.outputChunkBytes));
    }
  }
  checkOutput(size: number, label = "output padding"): void {
    this.check(size, this.columnLimits.maxOutputBytes - this.emittedBytes, label);
  }
  override async flushOutput(): Promise<void> {
    this.batchBytes = 0;
    await super.flushOutput();
  }
  private shellRemainingBytes(): number {
    const cleanup = this.context.registerCleanup;
    const shellBudget = cleanup && filesystemOutputBudgets.get(cleanup);
    return !shellBudget ? Infinity
      : "remainingBytes" in shellBudget && typeof shellBudget.remainingBytes === "function" ? shellBudget.remainingBytes() : 0;
  }
  async chunk(bytes: Uint8Array): Promise<void> {
    // Unknown or insufficient shell capacity retains the original write boundary.
    if (this.batchBytes + bytes.length > Math.min(ColumnBudget.outputChunkBytes, this.shellRemainingBytes())) await this.flushOutput();
    this.checkOutput(bytes.length, "output");
    this.emittedBytes += bytes.length;
    await this.output([bytes]);
    this.batchBytes += bytes.length;
    if (!this.batchOutput || this.batchBytes > this.shellRemainingBytes()) await this.flushOutput();
  }
  async padding(size: number, character = " "): Promise<void> {
    this.checkOutput(size);
    { const w = this.work(size); if (w) await w; }
    for (let remaining = size; remaining > 0; remaining -= ColumnBudget.outputChunkBytes) {
      await this.text(character.repeat(Math.min(remaining, ColumnBudget.outputChunkBytes)));
    }
  }
}

export class ColumnInputs {
  private readonly controller = new AbortController();
  private readonly inputs: Inputs;
  private readonly acquired: (() => Promise<void>)[] = [];
  private readonly opening = new Set<Promise<RecordReader>>();
  private readonly native: FuseFileSystem;
  private closed = false;
  private completion: Promise<void> | undefined;
  readonly signal: AbortSignal;
  readonly budget: ColumnBudget;

  constructor(context: CommandContext, limits: ColumnLimits) {
    this.signal = AbortSignal.any([context.signal, this.controller.signal]);
    inheritYieldCheckpoint(context.signal, this.signal);
    const fs = this.native = scopeFuseFileSystem(context.fs, () => this.admit(), this.signal);
    const stdin: ByteSource = { [Symbol.asyncIterator]: () => this.manage(context.stdin)[Symbol.asyncIterator]() };
    const scoped = new Proxy({ fs, stdin, signal: this.signal } as CommandContext, {
      get(target, key) {
        if (Object.hasOwn(target, key)) return Reflect.get(target, key, target);
        const value: unknown = Reflect.get(context, key, context);
        // Output admission is keyed by the original invocation cleanup callback.
        return typeof value === "function" && key !== "registerCleanup" ? value.bind(context) : value;
      },
    });
    this.budget = new ColumnBudget(scoped, limits);
    this.inputs = new Inputs(scoped, this.budget, 10);
    context.registerCleanup?.(this.close);
  }

  private admit(): void {
    this.signal.throwIfAborted();
    if (this.closed) throw new FsError("EPIPE", { message: "column input admission closed" });
  }

  private manage(source: ByteSource): ByteSource {
    this.admit();
    const iterator = source[Symbol.asyncIterator]();
    let done = false, completion: Promise<void> | undefined;
    const close = (): Promise<void> => {
      completion ??= Promise.resolve().then(async () => {
        if (!done) { done = true; await iterator.return?.(); }
      });
      return completion;
    };
    this.acquired.push(close);
    return { [Symbol.asyncIterator]() { return {
      async next() {
        if (done) return { done: true, value: undefined };
        const result = await iterator.next();
        if (result.done) done = true;
        return result;
      },
      async return() { await close(); return { done: true, value: undefined }; },
    }; } };
  }

  async open(name: string): Promise<RecordReader> {
    this.admit();
    const pending = this.inputs.open(name);
    this.opening.add(pending);
    try { return await pending; }
    finally { this.opening.delete(pending); }
  }

  readonly close = (): Promise<void> => {
    if (this.completion) return this.completion;
    this.closed = true;
    this.completion = Promise.resolve().then(async () => {
      let flushError: { error: unknown } | undefined;
      if (!this.budget.executionFailure && !this.signal.aborted && this.budget.hasPendingOutput()) {
        try { await this.budget.flushOutput(); } catch (error) { flushError = { error }; }
      }
      this.controller.abort(new FsError("EPIPE", { message: "column input transfer ended" }));
      await Promise.allSettled(this.opening);
      const results = await Promise.allSettled([this.inputs.close(), ...this.acquired.map(close => close())]);
      try { await this.native.destroy(); }
      catch (error) { results.push({ status: "rejected", reason: error }); }
      if (flushError) throw flushError.error;
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    }).finally(() => this.budget.dispose());
    return this.completion;
  };
}
