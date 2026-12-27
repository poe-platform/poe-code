import { getCommandArguments, type CommandContext } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface TsortLimits {
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  readonly maxInputBytes: number;
  readonly maxTokenBytes: number;
  readonly maxTokens: number;
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxBufferedBytes: number;
  readonly maxOutputBytes: number;
  readonly maxDiagnosticBytes: number;
  readonly maxWork: number;
  readonly maxEmptyChunks: number;
}

export interface TsortCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<TsortLimits>;
}

export function settings(options: TsortCommandsOptions): TsortLimits {
  const limits: TsortLimits = {
    maxArguments: Infinity, maxArgumentBytes: Infinity, maxInputBytes: Infinity,
    maxTokenBytes: Infinity, maxTokens: Infinity, maxNodes: Infinity,
    maxEdges: Infinity, maxBufferedBytes: Infinity, maxOutputBytes: Infinity,
    maxDiagnosticBytes: Infinity, maxWork: Infinity, maxEmptyChunks: Infinity, ...options.limits,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid tsort limit: ${name}`);
  }
  return Object.freeze(limits);
}

export class TsortError extends PublicDiagnostic {
  constructor(message: string, readonly usage = false) { super(message); }
}

export function raw(value: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < value.length; offset += 4096) result += Reflect.apply(String.fromCharCode, undefined, value.subarray(offset, offset + 4096));
  return result;
}

export function bytes(value: string): Uint8Array {
  const len = value.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = value.charCodeAt(i);
  return out;
}

export function quote(value: string, env: CommandContext["env"]): string {
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C").toUpperCase().split("@")[0]!;
  const utf8 = locale.endsWith("UTF-8") || locale.endsWith("UTF8");
  const latin1 = ["ISO-8859-1", "ISO8859-1", "LATIN1"].includes(locale.split(".")[1] ?? "");
  const escapes: Readonly<Record<string, string>> = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v", "\\": "\\\\", "'": utf8 ? "'" : "\\'" };
  // Diagnostics use byte-valued strings, including the UTF-8 quotation marks.
  let result = utf8 ? "\xe2\x80\x98" : "'";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    const code = character.charCodeAt(0);
    if (utf8 && code >= 0xc2 && code <= 0xf4) {
      const width = code < 0xe0 ? 2 : code < 0xf0 ? 3 : 4;
      const candidate = value.slice(index, index + width);
      let decoded: string | undefined;
      try { decoded = decoder.decode(bytes(candidate)); }
      catch { /* Invalid UTF-8 remains byte-escaped below. */ }
      if (decoded !== undefined && !/[\p{Cc}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]/u.test(decoded)) {
        result += decoded === "’" ? `\\${candidate}` : candidate;
        index += width - 1;
        continue;
      }
    }
    result += escapes[character] ?? ((code >= 32 && code < 127 || latin1 && code >= 160 && code <= 255) ? character : `\\${code.toString(8).padStart(3, "0")}`);
  }
  return result + (utf8 ? "\xe2\x80\x99" : "'");
}

export function fileQuote(value: string, env: CommandContext["env"]): string {
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C").toUpperCase().split("@")[0]!;
  const utf8 = locale.endsWith("UTF-8") || locale.endsWith("UTF8");
  const latin1 = ["ISO-8859-1", "ISO8859-1", "LATIN1"].includes(locale.split(".")[1] ?? "");
  const nonprinting = utf8 ? /[\p{Cc}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]/u : latin1 ? /[^\x20-\x7e\xa0-\xff]/ : /[^\x20-\x7e]/;
  let safe = value.length > 0 && !"#~".includes(value[0]!) && value !== "{" && value !== "}";
  let escaped = false;
  const escapes: Readonly<Record<string, string>> = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v" };
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let result = "'", inEscape = false;
  for (let index = 0; index < value.length; index++) {
    let octets = value[index]!;
    let character = octets;
    const code = octets.charCodeAt(0);
    let invalid = utf8 && code >= 128;
    if (utf8 && code >= 0xc2 && code <= 0xf4) {
      const width = code < 0xe0 ? 2 : code < 0xf0 ? 3 : 4;
      const candidate = value.slice(index, index + width);
      try {
        character = decoder.decode(bytes(candidate));
        octets = candidate;
        index += width - 1;
        invalid = false;
      } catch { /* Escape invalid bytes without replacing them or hiding valid neighbors. */ }
    }
    if (" !\"$&'()*:;<=>?[\\^`|".includes(character)) safe = false;
    if (invalid || nonprinting.test(character)) {
      safe = false;
      escaped = true;
      if (!inEscape) { result += "'$'"; inEscape = true; }
      for (const octet of octets) result += escapes[octet] ?? `\\${octet.charCodeAt(0).toString(8).padStart(3, "0")}`;
    } else {
      if (inEscape) { if (character !== "'") result += "''"; inEscape = false; }
      result += character === "'" ? "'\\''" : octets;
    }
  }
  if (safe) return value;
  if (!escaped) {
    if (value.includes("'") && !["$", "`", "\\", '"'].some(character => value.includes(character))) return `"${value}"`;
    return `'${value.split("'").join("'\\''")}'`;
  }
  return `${result}'`;
}

export class Budget {
  private work = 0;
  private checkpoint = 0;
  private retained = 0;
  private input = 0;
  private output = 0;
  private diagnostics = 0;
  private signalAborted: boolean;
  private readonly pollSignal: boolean;
  constructor(readonly context: CommandContext, readonly limits: TsortLimits, readonly signal: AbortSignal) {
    this.signalAborted = signal.aborted;
    this.pollSignal = Object.prototype.hasOwnProperty.call(signal, "aborted");
    if (!this.signalAborted && !this.pollSignal) {
      signal.addEventListener("abort", () => { this.signalAborted = true; }, { once: true });
    }
  }
  assertSignalOpen(): void {
    if (this.pollSignal ? this.signal.aborted : this.signalAborted) this.signal.throwIfAborted();
  }
  check(value: number, maximum: number, label: string): void {
    if (value > maximum || value < 0 || ((value | 0) !== value && !Number.isSafeInteger(value))) throw new TsortError(`${label} limit exceeded`);
  }
  charge(amount = 1): void {
    this.assertSignalOpen();
    this.check(this.work + amount, this.limits.maxWork, "work");
    this.work += amount;
  }
  /** Account for a scan with no remaining graph effects, stopping at the same
   * work refusal or cooperative checkpoint as individual node visits. Custom
   * signal accessors still observe each visit. */
  chargeScan(remaining: number): number {
    const amount = this.pollSignal ? 1 : Math.min(remaining,
      Math.max(1, 4096 - (this.work - this.checkpoint)),
      Math.max(1, Math.min(this.limits.maxWork, Number.MAX_SAFE_INTEGER) - this.work));
    this.charge(amount);
    return amount;
  }
  checkpointWork(): void | Promise<void> {
    this.assertSignalOpen();
    if (this.work - this.checkpoint < 4096) return;
    this.checkpoint = this.work;
    return yieldTurn(this.signal);
  }
  canRetain(amount: number): boolean { return amount <= this.limits.maxBufferedBytes - this.retained; }
  retain(amount: number): void {
    this.check(this.retained + amount, this.limits.maxBufferedBytes, "buffered bytes");
    this.retained += amount;
  }
  get remainingInputBytes(): number { return this.limits.maxInputBytes - this.input; }
  inputBytes(amount: number): void {
    this.check(this.input + amount, this.limits.maxInputBytes, "input bytes");
    this.input += amount;
  }
  emitted(amount: number, diagnostic: boolean): void {
    if (diagnostic) {
      this.check(this.diagnostics + amount, this.limits.maxDiagnosticBytes, "diagnostic bytes");
      this.diagnostics += amount;
    } else {
      this.check(this.output + amount, this.limits.maxOutputBytes, "output bytes");
      this.output += amount;
      this.charge(amount);
    }
  }
  arguments(): string[] {
    this.check(this.context.args.length, this.limits.maxArguments, "argument count");
    let total = 0;
    for (const argument of this.context.args) {
      total += argument.length;
      this.check(total, this.limits.maxArgumentBytes, "argument bytes");
      for (let offset = 0; offset < argument.length; offset++) {
        const unit = argument.charCodeAt(offset);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = argument.charCodeAt(++offset);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TsortError("arguments must contain well-formed Unicode");
        } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new TsortError("arguments must contain well-formed Unicode");
      }
    }
    total = 0;
    const values = this.context.argumentValues === undefined ? this.context.args : getCommandArguments(this.context).values;
    for (const argument of values) {
      total += shellValueByteLength(argument);
      this.check(total, this.limits.maxArgumentBytes, "argument bytes");
    }
    this.charge(total);
    this.retain(total * 8 + this.context.args.length * 64 + 128);
    total = 0;
    return getCommandArguments(this.context).values.map(argument => {
      total += shellValueByteLength(argument);
      this.check(total, this.limits.maxArgumentBytes, "argument bytes");
      this.charge(shellValueByteLength(argument));
      const value = shellValueBytes(argument);
      if (value.includes(0)) throw new TsortError("NUL is not supported in arguments");
      return raw(value);
    });
  }
}
