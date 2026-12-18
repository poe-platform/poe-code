import { utf8ByteLength } from "safe-bash-byte-engine";
import { UsageError } from "./format.js";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { escapeText } from "safe-bash-contracts/escaping";
import { FsError, writeBytes, type ByteSink, type CommandContext } from "safe-bash-contracts";
import type { DuLimits } from "./options.js";

const utf8Encoder = new TextEncoder();

export class DuLimitError extends FsError {
  constructor(label: string) { super("EFBIG", { message: `du ${label} limit exceeded` }); }
}

export class Budget {
  exhaustion: { readonly reason: unknown } | undefined;
  private steps = 0;
  private entries = 0;
  private metadata = 0;
  private output = 0;
  private operations = 0;
  private closed = false;
  private completion: Promise<void> | undefined;
  private readonly memoryScopes = new Set<Disposable>();
  private readonly cancellation = new AbortController();
  private readonly ioSignal: AbortSignal;
  private outputSignal: AbortSignal | undefined;
  private readonly work = new Set<Promise<unknown>>();
  private readonly pending = new Set<() => void>();
  private boundSignal: AbortSignal | undefined;
  private readonly onSignalAbort = (): void => {
    const callbacks = [...this.pending];
    this.pending.clear();
    for (const cancel of callbacks) cancel();
  };

  constructor(readonly context: CommandContext, readonly limits: DuLimits, readonly caller: CommandContext = context) {
    this.ioSignal = AbortSignal.any([caller.signal, this.cancellation.signal]);
    inheritYieldCheckpoint(context.signal, this.ioSignal);
  }

  private bindSignal(signal: AbortSignal): void {
    if (this.boundSignal === signal) return;
    this.boundSignal?.removeEventListener("abort", this.onSignalAbort);
    this.boundSignal = signal;
    signal.addEventListener("abort", this.onSignalAbort, { once: true });
  }

  readonly close = (): Promise<void> => {
    if (this.completion) return this.completion;
    this.closed = true;
    this.boundSignal?.removeEventListener("abort", this.onSignalAbort);
    this.boundSignal = undefined;
    this.cancellation.abort(this.context.signal.aborted ? this.context.signal.reason : new Error("du invocation closed"));
    for (const cancel of this.pending) {
      cancel();
    }
    this.pending.clear();
    this.completion = Promise.allSettled([...this.work]).then(() => {
      for (const memory of this.memoryScopes) memory[Symbol.dispose]();
    });
    return this.completion;
  };

  private track<Result>(promise: Promise<Result>): Promise<Result> {
    this.work.add(promise);
    void promise.then(() => this.work.delete(promise), () => this.work.delete(promise));
    return promise;
  }

  active(signal = this.context.signal): void {
    if (this.exhaustion) throw this.exhaustion.reason;
    signal.throwIfAborted();
    try { this.caller.checkBudget?.(); }
    catch (reason) { this.exhaustion = { reason }; throw reason; }
    if (this.closed) throw new Error("du invocation closed");
  }

  memory(bytes = 0) {
    const releases = new Set<() => void>();
    const memory = {
      reserve: (size: number): (() => void) | undefined => {
        this.active();
        if (size === 0 || !this.context.memoryBudget) return undefined;
        this.check(size, Number.MAX_SAFE_INTEGER, "memory");
        let release: () => void;
        // Include the release closure and set slots retained for this admission.
        this.check(size + 96, Number.MAX_SAFE_INTEGER, "memory");
        try { release = this.context.memoryBudget.reserve(size + 96); }
        catch (reason) { this.exhaustion = { reason }; throw reason; }
        const retire = (): void => { if (releases.delete(retire)) release(); };
        releases.add(retire);
        this.active();
        return retire;
      },
      [Symbol.dispose]: (): void => {
        for (const release of releases) release();
        this.memoryScopes.delete(memory);
      },
    };
    this.memoryScopes.add(memory);
    try { memory.reserve(bytes); }
    catch (error) { memory[Symbol.dispose](); throw error; }
    return memory;
  }

  check(value: number, maximum: number, label: string, signal = this.context.signal): void {
    this.active(signal);
    if (!Number.isSafeInteger(value) || value > maximum) throw new DuLimitError(label);
  }

  step(count = 1): void {
    this.check(count, this.limits.maxSteps - this.steps, "work");
    this.steps += count;
  }

  entry(): void { this.check(++this.entries, this.limits.maxEntries, "entry"); }

  get remainingEntries(): number { return this.limits.maxEntries - this.entries; }

  get remainingMetadataBytes(): number { return this.limits.maxMetadataBytes - this.metadata; }

  get remainingSteps(): number { return this.limits.maxSteps - this.steps; }

  text(value: string | Uint8Array): void {
    this.check(value.length, this.limits.maxPathBytes, "path/name");
    this.step(value.length + 1);
    const bytes = typeof value === "string" ? utf8ByteLength(value) : value.length;
    this.check(bytes, this.limits.maxPathBytes, "path/name");
    this.check(bytes, this.limits.maxMetadataBytes - this.metadata, "metadata");
    this.metadata += bytes;
  }

  wait<Result>(operation: () => Promise<Result>): Promise<Result> {
    this.active();
    return this.track(this.waitTask(operation));
  }

  private async waitTask<Result>(operation: () => Promise<Result>): Promise<Result> {
    this.active();
    const { signal } = this.context;
    this.bindSignal(signal);
    let cancel!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(signal.aborted ? signal.reason : new Error("du invocation closed"));
      this.pending.add(cancel);
    });
    try {
      const result = await Promise.race([Promise.resolve().then(() => { this.active(); return operation(); }), aborted]);
      this.active();
      return result;
    } finally {
      this.pending.delete(cancel);
    }
  }

  async fs<Result>(operation: () => Promise<Result>): Promise<Result> {
    this.step();
    if (++this.operations % 64 === 0) {
      await this.wait(() => yieldTurn(this.ioSignal));
    }
    return this.wait(operation);
  }

  async emit(sink: ByteSink, text: string | Uint8Array, signal = this.context.signal): Promise<void> {
    this.check(text.length, this.limits.maxOutputBytes - this.output, "output", signal);
    const size = typeof text === "string" ? utf8ByteLength(text) : text.length;
    this.check(size, this.limits.maxOutputBytes - this.output, "output", signal);
    this.output += size;
    using ignoredMemory = this.memory(typeof text === "string" ? size : 0);
    const bytes = typeof text === "string" ? utf8Encoder.encode(text) : text;
    const ioSignal = signal === this.caller.signal ? this.ioSignal : (this.outputSignal ??= AbortSignal.any([signal, this.cancellation.signal]));
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      this.active(signal);
      using ignoredChunk = this.memory(Math.min(16384, bytes.length - offset));
      await this.track(writeBytes(sink, bytes.slice(offset, offset + 16384), ioSignal));
    }
  }

  async diagnostic(error: unknown, path?: string | Uint8Array): Promise<void> {
    this.active(this.caller.signal);
    using ignoredMemory = this.memory(65536 + (path?.length ?? 0) * 24);
    const raw = error instanceof UsageError ? error.message : publicDiagnosticMessage(error, this.context.onInternalError);
    const maximum = 4096;
    const short = raw.length > maximum ? raw.slice(0, maximum) + " [diagnostic truncated]" : raw;
    const message = short.replace(/^[A-Z][A-Z0-9]+: /u, "");
    const location = path === undefined ? "" : `${JSON.stringify(typeof path === "string" ? path : new TextDecoder("utf-8", { ignoreBOM: true }).decode(path))}: `;
    await this.emit(this.caller.stderr, escapeText(`du: ${location}${message.replace(/[\x00-\x1f\x7f]/gu, character => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`)}\n`, "diagnostic"), this.caller.signal);
  }
}
