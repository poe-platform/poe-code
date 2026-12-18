import { getCommandArguments, type CommandContext } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface FactorLimits {
  readonly maxValue: number | bigint;
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  readonly maxInputBytes: number;
  readonly maxTokenBytes: number;
  readonly maxNumbers: number;
  readonly maxBufferedBytes: number;
  readonly maxOutputBytes: number;
  readonly maxDiagnosticBytes: number;
  readonly maxWork: number;
  readonly maxEmptyChunks: number;
}

export interface FactorCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: { readonly [K in keyof FactorLimits]?: FactorLimits[K] | undefined };
}

export function settings(options: FactorCommandsOptions): FactorLimits {
  const limits: FactorLimits = {
    maxValue: Infinity, maxArguments: Infinity, maxArgumentBytes: Infinity,
    maxInputBytes: Infinity, maxTokenBytes: Infinity, maxNumbers: Infinity,
    maxBufferedBytes: Infinity, maxOutputBytes: Infinity,
    maxDiagnosticBytes: Infinity, maxWork: Infinity, maxEmptyChunks: Infinity,
    ...Object.fromEntries(Object.entries(options.limits ?? {}).filter(([, value]) => value !== undefined)),
  };
  for (const [name, value] of Object.entries(limits)) {
    if (name === "maxValue" && typeof value === "bigint" && value > 0n) continue;
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid factor limit: ${name}`);
  }
  return Object.freeze(limits);
}

export class FactorError extends PublicDiagnostic {
  constructor(message: string, readonly usage = false) { super(message); }
}

export function raw(value: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < value.length; offset += 4096) result += String.fromCharCode(...value.subarray(offset, offset + 4096));
  return result;
}

export function bytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i);
  return out;
}

const escapes: Readonly<Record<string, string>> = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v", "\\": "\\\\", "'": "\\'" };

export function quote(value: string, budget: Budget, suffixLength: number): string {
  const env = budget.context.env;
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C").toLowerCase();
  const utf8 = locale.includes("utf-8") || locale.includes("utf8");
  // Strings here contain raw bytes, including the UTF-8 quotation marks.
  // Keep malformed input intact and count emitted bytes, not Unicode units.
  const open = utf8 ? "\xe2\x80\x98" : "'", close = utf8 ? "\xe2\x80\x99" : "'";
  function* parts(): Generator<string> {
    for (let offset = 0; offset < value.length;) {
      budget.charge();
      const first = value.charCodeAt(offset);
      let size = 1, point = first;
      if (utf8 && first >= 0xc2 && first <= 0xf4) {
        const count = first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
        point = first & (0x7f >> count);
        let valid = offset + count <= value.length;
        for (let i = 1; valid && i < count; i++) {
          const next = value.charCodeAt(offset + i);
          valid = next >= 0x80 && next <= 0xbf;
          point = point * 64 + (next & 0x3f);
        }
        const minimum = count === 2 ? 0x80 : count === 3 ? 0x800 : 0x10000;
        if (valid && point >= minimum && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
          && !/[\p{Cc}\p{Cn}\p{Zl}\p{Zp}]/u.test(String.fromCodePoint(point))) size = count;
      }
      const character = value.slice(offset, offset + size);
      if (character === close) yield "\\" + character;
      else if (size > 1 || character === "'" && utf8) yield character;
      else yield escapes[character] ?? (first >= 32 && first < 127 ? character : `\\${first.toString(8).padStart(3, "0")}`);
      offset += size;
    }
  }
  let length = open.length + close.length;
  for (const part of parts()) length += part.length;
  budget.diagnosticRoom(length + suffixLength);
  let result = open;
  for (const part of parts()) result += part;
  return result + close;
}

export class Budget {
  failure: { reason: unknown } | undefined;
  private work = 0;
  private checkpoint = 0;
  private retained = 0;
  private readonly reservations = new Set<() => void>();
  private input = 0;
  private numbers = 0;
  private output = 0;
  private diagnostics = 0;
  private signalAborted = false;
  private readonly pollSignal: boolean;
  constructor(readonly context: CommandContext, readonly limits: FactorLimits, readonly signal: AbortSignal) {
    this.pollSignal = Object.prototype.hasOwnProperty.call(signal, "aborted");
    if (signal.aborted) {
      this.signalAborted = true;
    } else if (!this.pollSignal) {
      signal.addEventListener("abort", () => { this.signalAborted = true; }, { once: true });
    }
  }
  check(value: number, maximum: number, label: string): void {
    if ((value | 0) === value && value >= 0) {
      if (value <= maximum) return;
      throw new FactorError(`${label} limit exceeded`);
    }
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) throw new FactorError(`${label} limit exceeded`);
  }
  charge(amount = 1): void {
    if (this.signalAborted || (this.pollSignal && this.signal.aborted)) this.signal.throwIfAborted();
    try { this.context.checkBudget?.(); }
    catch (reason) { this.failure = { reason }; throw reason; }
    const next = this.work + amount;
    this.check(next, this.limits.maxWork, "work");
    this.work = next;
  }
  checkpointWork(): void | Promise<void> {
    if (this.signalAborted || (this.pollSignal && this.signal.aborted)) this.signal.throwIfAborted();
    if (this.work - this.checkpoint < 1024) return;
    this.checkpoint = this.work;
    return yieldTurn(this.signal);
  }
  retain(amount: number): () => void {
    this.check(this.retained + amount, this.limits.maxBufferedBytes, "buffered bytes");
    let release: (() => void) | undefined;
    try { release = amount ? this.context.memoryBudget?.reserve(amount) : undefined; }
    catch (reason) { this.failure = { reason }; throw reason; }
    this.retained += amount;
    const dispose = () => {
      if (!this.reservations.delete(dispose)) return;
      this.retained -= amount;
      release?.();
    };
    this.reservations.add(dispose);
    return dispose;
  }
  close(): void {
    for (const release of this.reservations) release();
  }
  number(): void { this.check(++this.numbers, this.limits.maxNumbers, "numbers"); this.charge(); }
  inputBytes(amount: number): void {
    this.check(this.input + amount, this.limits.maxInputBytes, "input bytes");
    this.input += amount;
  }
  outputRoom(amount: number): void { this.check(this.output + amount, this.limits.maxOutputBytes, "output bytes"); }
  diagnosticRoom(amount: number): void { this.check(this.diagnostics + amount, this.limits.maxDiagnosticBytes, "diagnostic bytes"); }
  emitted(amount: number, diagnostic: boolean): void {
    if (diagnostic) { this.diagnosticRoom(amount); this.diagnostics += amount; }
    else { this.outputRoom(amount); this.charge(amount); this.output += amount; }
  }
  arguments(): string[] {
    this.check(this.context.args.length, this.limits.maxArguments, "argument count");
    let total = 0;
    const values = this.context.argumentValues === undefined ? this.context.args : getCommandArguments(this.context).values;
    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      const argument = this.context.args[index]!;
      const text = typeof value === "string";
      const minimum = text ? argument.length : shellValueByteLength(value);
      total += minimum;
      this.check(total, this.limits.maxArgumentBytes, "argument bytes");
      // UTF-16 length bounds UTF-8 work from below; owned bytes have an exact length.
      this.charge(minimum);
      for (let offset = 0; offset < argument.length; offset++) {
        this.charge(0);
        const unit = argument.charCodeAt(offset);
        const extra = unit < 0x80 ? 0 : unit < 0x800 ? 1 : 2;
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = argument.charCodeAt(++offset);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new FactorError("arguments must contain well-formed Unicode");
        } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new FactorError("arguments must contain well-formed Unicode");
        if (text && extra) {
          total += extra;
          this.check(total, this.limits.maxArgumentBytes, "argument bytes");
          this.charge(extra);
        }
      }
    }
    this.charge(0);
    this.retain(total * 8 + this.context.args.length * 64 + 128);
    return getCommandArguments(this.context).values.map(argument => {
      const value = shellValueBytes(argument);
      if (value.includes(0)) throw new FactorError("NUL is not supported in arguments");
      return raw(value);
    });
  }
}
