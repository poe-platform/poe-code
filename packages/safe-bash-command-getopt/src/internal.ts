import { getCommandArguments, type CommandContext } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface GetoptLimits {
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  readonly maxInputBytes: number;
  readonly maxSchemaBytes: number;
  readonly maxLongOptions: number;
  readonly maxBufferedBytes: number;
  readonly maxOutputBytes: number;
  readonly maxDiagnosticBytes: number;
  readonly maxWork: number;
}

export interface GetoptCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: { readonly [K in keyof GetoptLimits]?: GetoptLimits[K] | undefined };
}

export function settings(options: GetoptCommandsOptions): GetoptLimits {
  const limits: GetoptLimits = {
    maxArguments: Infinity, maxArgumentBytes: Infinity, maxInputBytes: Infinity,
    maxSchemaBytes: Infinity, maxLongOptions: Infinity, maxBufferedBytes: Infinity,
    maxOutputBytes: Infinity, maxDiagnosticBytes: Infinity, maxWork: Infinity,
    ...Object.fromEntries(Object.entries(options.limits ?? {}).filter(([, value]) => value !== undefined)),
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid getopt limit: ${name}`);
  }
  return Object.freeze(limits);
}

export class GetoptError extends PublicDiagnostic {
  constructor(message: string, readonly status = 3, readonly usage = false) { super(message); }
}

export class Budget {
  private work = 0;
  private quantum = 0;
  private retained = 0;
  private diagnosticRetained = 0;
  private schemaBytes = 0;
  private output = 0;
  private diagnostics = 0;
  private readonly reservations = new Set<() => void>();
  constructor(readonly context: CommandContext, readonly limits: GetoptLimits, readonly signal: AbortSignal) {}
  check(value: number, maximum: number, label: string): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) throw new GetoptError(`${label} limit exceeded`);
  }
  step(amount = 1, diagnostic = false): void | Promise<void> {
    this.signal.throwIfAborted();
    this.context.checkBudget?.();
    if (!diagnostic) { this.check(this.work + amount, this.limits.maxWork, "work"); this.work += amount; }
    this.quantum += amount;
    if (this.quantum >= 1024) {
      this.quantum = 0;
      return yieldTurn(this.signal);
    }
  }
  retain(amount: number, diagnostic = false): () => void {
    this.signal.throwIfAborted();
    this.check((diagnostic ? this.diagnosticRetained : this.retained) + amount,
      diagnostic ? this.limits.maxDiagnosticBytes : this.limits.maxBufferedBytes,
      diagnostic ? "diagnostic buffered bytes" : "buffered bytes");
    const release = this.context.memoryBudget?.reserve(amount);
    if (diagnostic) this.diagnosticRetained += amount;
    else this.retained += amount;
    const retire = (): void => {
      if (!this.reservations.delete(retire)) return;
      if (diagnostic) this.diagnosticRetained -= amount;
      else this.retained -= amount;
      release?.();
    };
    this.reservations.add(retire);
    return retire;
  }
  close(): void {
    const failures: unknown[] = [];
    for (const release of this.reservations) {
      try { release(); } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "getopt memory cleanup failed");
  }
  schema(amount: number): void {
    this.check(this.schemaBytes + amount, this.limits.maxSchemaBytes, "schema bytes");
    this.schemaBytes += amount;
  }
  room(amount: number, diagnostic = false): void {
    this.check((diagnostic ? this.diagnostics : this.output) + amount,
      diagnostic ? this.limits.maxDiagnosticBytes : this.limits.maxOutputBytes, diagnostic ? "diagnostic bytes" : "output bytes");
  }
  emitted(amount: number, diagnostic: boolean): void {
    this.room(amount, diagnostic);
    if (diagnostic) this.diagnostics += amount;
    else this.output += amount;
  }
  async arguments(): Promise<string[]> {
    this.signal.throwIfAborted();
    this.context.checkBudget?.();
    const args = this.context.args;
    this.check(args.length, this.limits.maxArguments, "argument count");
    let total = 0;
    for (const argument of args) {
      this.check(argument.length, this.limits.maxArgumentBytes, "argument bytes");
      total += argument.length;
      this.check(total, this.limits.maxInputBytes, "input bytes");
      for (let offset = 0; offset < argument.length; offset++) {
        const pending = this.step();
        if (pending) await pending;
        const unit = argument.charCodeAt(offset);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = argument.charCodeAt(++offset);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new GetoptError("arguments must contain well-formed Unicode", 2);
        } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new GetoptError("arguments must contain well-formed Unicode", 2);
      }
    }
    const values = this.context.argumentValues === undefined ? args : getCommandArguments(this.context).values;
    total = 0;
    for (const argument of values) {
      const pending = this.step();
      if (pending) await pending;
      const size = shellValueByteLength(argument);
      this.check(size, this.limits.maxArgumentBytes, "argument bytes");
      total += size;
      this.check(total, this.limits.maxInputBytes, "input bytes");
    }
    this.retain(total * 8 + args.length * 64 + 256);
    this.signal.throwIfAborted();
    const owned = getCommandArguments(this.context).values;
    const result: string[] = [];
    for (const argument of owned) {
      const pending = this.step();
      if (pending) await pending;
      const value = shellValueBytes(argument);
      let text = "";
      for (let offset = 0; offset < value.length; offset += 256) {
        const end = Math.min(offset + 256, value.length);
        for (let index = offset; index < end; index++) {
          const pending = this.step();
          if (pending) await pending;
          if (value[index] === 0) throw new GetoptError("NUL is not supported in arguments", 2);
        }
        text += Reflect.apply(String.fromCharCode, undefined, value.subarray(offset, end));
      }
      result.push(text);
    }
    return result;
  }
}
