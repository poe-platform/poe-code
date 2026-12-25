import { subscribeAbort } from "safe-bash-contracts";
import { nameParts } from "./names.js";
import { utf8ByteLength } from "safe-bash-byte-engine";
const treeUtf8Encoder = new TextEncoder();
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { escapeText } from "safe-bash-contracts/escaping";
import { FsError, writeBytes, type ByteSink, type CommandContext } from "safe-bash-contracts";
import type { TreeLimits } from "./options.js";
import { environmentCharset, type Charset } from "./charset.js";

export class UsageError extends Error {
  constructor(message: string, readonly exitCode = 2) { super(message); }
}

export class UnsupportedSortError extends UsageError {
  constructor(mode: string) { super(`unsupported sort: ${mode}`, 1); }
}

export class TreeLimitError extends FsError {
  constructor(label: string, maximum: number) {
    super("EFBIG", { message: `tree ${label} limit exceeded (${maximum})` });
  }
}

export function message(error: unknown, budget: WalkBudget): string {
  const text = publicDiagnosticMessage(error, budget.context.onInternalError);
  budget.text(text);
  return error instanceof Error ? text.replace(/^[A-Z][A-Z0-9]+: /u, "") : text;
}

export function escaped(value: string, budget: WalkBudget): string {
  budget.outputText(value);
  return escapeText(value, "display", size => budget.checkOutput(size));
}

export function escapedName(value: string | Uint8Array, budget: WalkBudget): string {
  budget.outputText(value);
  let result = "", bytes = 0;
  for (const character of typeof value === "string" ? value : nameParts(value)) {
    budget.step();
    if (typeof character === "number") {
      const part = `\\${character.toString(8).padStart(3, "0")}`;
      bytes += part.length;
      budget.checkOutput(bytes);
      result += part;
      continue;
    }
    const point = character.codePointAt(0)!;
    const utf8 = point >= 127 && budget.filenameCharset() === "UTF-8";
    const part = utf8 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(character) ? character
      : escapeText(character, "display");
    bytes += utf8ByteLength(part);
    budget.checkOutput(bytes);
    result += part;
  }
  return result;
}

export class WalkBudget {
  private entries = 0;
  private metadata = 0;
  private output = 0;
  private steps = 0;
  private operations = 0;
  private nameCharset: Charset | undefined;
  constructor(readonly context: CommandContext, readonly limits: TreeLimits) {}

  get remainingMetadataBytes(): number { return this.limits.maxMetadataBytes - this.metadata; }

  metadataBytes(count: number): void {
    this.check(this.metadata += count, this.limits.maxMetadataBytes, "metadata");
  }

  get remainingEntries(): number { return this.limits.maxEntries - this.entries; }

  filenameCharset(): Charset { return this.nameCharset ??= environmentCharset(this, false); }

  check(value: number, maximum: number, label: string): void {
    this.context.signal.throwIfAborted();
    if (value > maximum) throw new TreeLimitError(label, maximum);
  }

  step(count = 1): void { this.check(this.steps += count, this.limits.maxSteps, "work"); }

  entry(count = 1): void { this.check(this.entries += count, this.limits.maxEntries, "entry"); }

  text(value: string | Uint8Array): void {
    this.check(value.length, this.limits.maxPathBytes, "path/name");
    this.check(this.metadata + value.length, this.limits.maxMetadataBytes, "metadata");
    const size = typeof value === "string" ? utf8ByteLength(value) : value.length;
    this.check(size, this.limits.maxPathBytes, "path/name");
    this.check(this.metadata += size, this.limits.maxMetadataBytes, "metadata");
  }

  checkOutput(size: number): void { this.check(this.output + size, this.limits.maxOutputBytes, "output"); }

  outputText(value: string | Uint8Array): number {
    this.checkOutput(value.length);
    const size = typeof value === "string" ? utf8ByteLength(value) : value.length;
    this.checkOutput(size);
    return size;
  }

  async fs<Result>(operation: () => Promise<Result>): Promise<Result> {
    this.step();
    const { signal } = this.context;
    if (++this.operations % 64 === 0) {
      await yieldTurn(signal);
    }
    signal.throwIfAborted();
    const result = await new Promise<Result>((resolve, reject) => {
      const unsubscribe = subscribeAbort(signal, () => reject(signal.reason));
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation();
      }).then(
        value => { unsubscribe(); resolve(value); },
        error => { unsubscribe(); reject(error); },
      );
    });
    signal.throwIfAborted();
    return result;
  }

  async emit(sink: ByteSink, value: string): Promise<void> {
    this.outputText(value);
    await this.emitBytes(sink, treeUtf8Encoder.encode(value));
  }

  async emitBytes(sink: ByteSink, bytes: Uint8Array): Promise<void> {
    this.checkOutput(bytes.length);
    this.output += bytes.length;
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      await writeBytes(sink, bytes.slice(offset, offset + 16384), this.context.signal);
      this.context.signal.throwIfAborted();
    }
  }
}
