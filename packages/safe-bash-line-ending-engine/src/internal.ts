import { getCommandArguments, type CommandContext, type FsError } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface LineEndingLimits {
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxBufferedBytes: number;
  readonly maxDiagnosticBytes: number;
  readonly maxFiles: number;
  readonly maxWork: number;
  readonly maxEmptyChunks: number;
  readonly maxPathBytes: number;
  readonly maxDepth: number;
  readonly maxTempAttempts: number;
  readonly chunkSize: number;
}
export interface LineEndingCommandsOptions { readonly replace?: boolean; readonly limits?: Partial<LineEndingLimits> }
export type Direction = "dos2unix" | "unix2dos";
export interface ConversionOptions {
  keepBom: boolean;
  addBom: boolean;
  keepUtf16: boolean;
  assume: "bytes" | "le" | "be";
  force: boolean;
  quiet: boolean;
  newline: boolean;
  sevenBit: boolean;
  codePage?: import("./iso.js").CodePage;
  mac: boolean;
  keepDate: boolean;
  newFile: boolean;
  addEol: boolean;
  verbose: boolean;
  allowChown: boolean;
}
export function settings(options: LineEndingCommandsOptions): LineEndingLimits {
  const limits: LineEndingLimits = {
    maxArguments: Infinity, maxArgumentBytes: Infinity, maxInputBytes: Infinity, maxOutputBytes: Infinity,
    maxBufferedBytes: Infinity, maxDiagnosticBytes: Infinity, maxFiles: Infinity, maxWork: Infinity,
    maxEmptyChunks: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxTempAttempts: Infinity, chunkSize: 16_384,
    ...options.limits,
  };
  for (const [name, value] of Object.entries(options.limits ?? {})) if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid line-ending limit: ${name}`);
  return Object.freeze(limits);
}
export class LineEndingError extends PublicDiagnostic {
  constructor(message: string, readonly status = 1) { super(message); }
}
export class Budget {
  executionFailure: { reason: unknown } | undefined;
  private work = 0;
  private quantum = 0;
  private memory = 0;
  private readonly reservations = new Set<() => void>();
  private input = 0;
  private output = 0;
  private diagnostics = 0;
  private files = 0;
  private signalAborted: boolean;
  private readonly pollSignal: boolean;
  constructor(readonly context: CommandContext, readonly limits: LineEndingLimits, readonly signal: AbortSignal, private readonly caller: AbortSignal, private readonly admission: { closed: boolean }) {
    this.signalAborted = signal.aborted;
    this.pollSignal = Object.prototype.hasOwnProperty.call(signal, "aborted");
    if (!this.signalAborted && !this.pollSignal) {
      signal.addEventListener("abort", () => { this.signalAborted = true; }, { once: true });
    }
  }
  assertOpen(): void {
    if (this.pollSignal ? this.signal.aborted : this.signalAborted) this.signal.throwIfAborted();
    if (this.admission.closed) throw new LineEndingError("command is closed");
    this.checkExecution();
  }
  checkExecution(): void {
    if (this.executionFailure) throw this.executionFailure.reason;
    try { this.context.checkBudget?.(); }
    catch (reason) { this.executionFailure = { reason }; throw reason; }
  }
  check(value: number, maximum: number, label: string): void {
    if (value > maximum || value < 0 || ((value | 0) !== value && !Number.isSafeInteger(value))) throw new LineEndingError(`${label} limit exceeded`);
  }
  get remainingBufferedBytes(): number { return this.limits.maxBufferedBytes - this.memory; }
  retain(amount: number): void { this.check(this.memory + amount, this.limits.maxBufferedBytes, "buffered bytes"); this.memory += amount; }
  reserve(amount: number): () => void {
    this.assertOpen();
    this.retain(amount);
    let releaseShared: (() => void) | undefined;
    try {
      if (amount) releaseShared = this.context.memoryBudget?.reserve(amount);
      this.assertOpen();
    } catch (error) {
      this.retain(-amount);
      releaseShared?.();
      throw error;
    }
    const release = () => {
      if (!this.reservations.delete(release)) return;
      this.retain(-amount);
      releaseShared?.();
    };
    this.reservations.add(release);
    return release;
  }
  release(): void { for (const release of this.reservations) release(); }
  incoming(amount: number): void { this.check(this.input + amount, this.limits.maxInputBytes, "input bytes"); this.input += amount; }
  emitted(amount: number, diagnostic = false): void {
    if (diagnostic) { this.check(this.diagnostics + amount, this.limits.maxDiagnosticBytes, "diagnostic bytes"); this.diagnostics += amount; }
    else { this.check(this.output + amount, this.limits.maxOutputBytes, "output bytes"); this.output += amount; }
  }
  file(): void { this.check(++this.files, this.limits.maxFiles, "file count"); }
  step(amount = 1): void | Promise<void> {
    this.assertOpen();
    this.check(this.work + amount, this.limits.maxWork, "work"); this.work += amount;
    this.quantum += amount;
    if (this.quantum < 1024) return;
    this.quantum = 0;
    return yieldTurn(this.caller).then(() => {
      this.assertOpen();
    });
  }
  async arguments(): Promise<string[]> {
    const args = this.context.args;
    this.assertOpen();
    const count = args.length;
    this.assertOpen();
    this.check(count, this.limits.maxArguments, "argument count");
    const argumentValues = this.context.argumentValues;
    this.assertOpen();
    const carrier = argumentValues === undefined ? undefined : getCommandArguments({ args, argumentValues });
    const snapshot: string[] = [];
    this.reserve(count * 64);
    let total = 0;
    for (let index = 0; index < count; index++) {
      const argument = args[index]!;
      this.assertOpen();
      if (typeof argument !== "string") throw new LineEndingError("arguments must be strings");
      this.check(argument.length, this.limits.maxPathBytes, "argument bytes");
      total += argument.length;
      this.check(total, this.limits.maxArgumentBytes, "argument bytes");
      this.reserve(argument.length * 12);
      snapshot.push(argument);
    }
    for (const argument of snapshot) {
      for (let index = 0; index < argument.length; index++) {
        { const s = this.step(); if (s) await s; }
        const unit = argument.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = argument.charCodeAt(++index);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new LineEndingError("arguments must be valid UTF-8 paths");
        } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new LineEndingError("arguments must be valid UTF-8 paths");
      }
    }
    const values = (carrier ?? getCommandArguments({ args: snapshot })).values;
    total = 0;
    for (const value of values) {
      const length = shellValueByteLength(value);
      this.check(length, this.limits.maxPathBytes, "argument bytes");
      total += length; this.check(total, this.limits.maxArgumentBytes, "argument bytes");
    }
    const result: string[] = [];
    for (const value of values) {
      { const s = this.step(shellValueByteLength(value)); if (s) await s; }
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(shellValueBytes(value)); }
      catch { throw new LineEndingError("arguments must be valid UTF-8 paths"); }
      if (text.includes("\0")) throw new LineEndingError("NUL is not supported in paths");
      result.push(text);
    }
    return result;
  }
}
export function missing(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"; }

export function filesystemMessage(error: FsError): string {
  const messages: Partial<Record<FsError["code"], string>> = {
    EACCES: "Permission denied", EPERM: "Operation not permitted", EIO: "Input/output error",
    ENOENT: "No such file or directory", ENOSPC: "No space left on device", EROFS: "Read-only file system",
    EAGAIN: "Resource temporarily unavailable", EBADF: "Bad file descriptor", EBUSY: "Device or resource busy",
    EEXIST: "File exists", EFBIG: "File too large", EINTR: "Interrupted system call", EINVAL: "Invalid argument",
    EISDIR: "Is a directory", ELOOP: "Too many levels of symbolic links", EMFILE: "Too many open files",
    ENAMETOOLONG: "File name too long", ENFILE: "Too many open files in system", ENOMEM: "Cannot allocate memory",
    ENOTDIR: "Not a directory", ENOTEMPTY: "Directory not empty", ENOTSUP: "Operation not supported",
    EOPNOTSUPP: "Operation not supported", EPIPE: "Broken pipe", ESTALE: "Stale file handle",
  };
  return messages[error.code] ?? error.code;
}
