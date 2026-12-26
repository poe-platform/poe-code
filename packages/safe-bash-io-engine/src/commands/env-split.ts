import { yieldTurn } from "safe-bash-contracts/yield";
import { createCommandArguments, getCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { concatShellValues, getEnvironmentValue, shellValueByteLength, shellValueBytes, type ShellValue } from "safe-bash-contracts/value";
import { decoder, encoder, UsageError, type ParsedOptions } from "../internal.js";

import { setEnvSignalOption, type EnvSignalOptions } from "./env-signals.js";
export { EnvProcessSignals, EnvSignalError } from "./env-signals.js";

export class EnvSplitError extends Error {}

// GNU quote(): single delimiters with C escapes (distinct from shell quoting).
export function quoteEnvArgument(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  const escapes: Readonly<Record<number, string>> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 39: "\\'", 92: "\\\\" };
  let result = "'";
  for (const byte of bytes) result += escapes[byte] ?? (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : `\\${byte.toString(8).padStart(3, "0")}`);
  return result + "'";
}

export interface EnvSplitLimits {
  readonly bytes?: number;
  readonly arguments?: number;
  readonly expansions?: number;
  readonly work?: number;
}

class SplitWork {
  private bytes = 0;
  private arguments = 0;
  private expansions = 0;
  private work = 0;
  private nextYield = 4096;

  constructor(private readonly signal: AbortSignal, private readonly limits: EnvSplitLimits, private readonly checkBudget?: () => void) {
    signal.throwIfAborted();
    checkBudget?.();
    for (const value of Object.values(limits)) if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new EnvSplitError("Invalid split-string limit");
  }

  async account(text: string | Uint8Array): Promise<void> {
    this.signal.throwIfAborted();
    this.checkBudget?.();
    if (text.length > (this.limits.bytes ?? Infinity) - this.bytes) throw new EnvSplitError(`split-string byte limit exceeded (${this.limits.bytes})`);
    for (let offset = 0; offset < text.length;) {
      if (offset) await this.pause();
      const end = Math.min(offset + 4096, text.length);
      while (offset < end) {
        const character = typeof text === "string" ? text.codePointAt(offset)! : text[offset]!;
        this.bytes += typeof text !== "string" || character < 0x80 ? 1 : character < 0x800 ? 2 : character < 0x10000 ? 3 : 4;
        if (this.bytes > (this.limits.bytes ?? Infinity)) throw new EnvSplitError(`split-string byte limit exceeded (${this.limits.bytes})`);
        if (character === 0) throw new EnvSplitError("NUL is not supported in -S strings");
        offset += typeof text === "string" && character > 0xffff ? 2 : 1;
      }
    }
  }

  argument(): void {
    if (++this.arguments > (this.limits.arguments ?? Infinity)) throw new EnvSplitError(`split-string argument limit exceeded (${this.limits.arguments})`);
  }

  expansion(): void {
    this.signal.throwIfAborted();
    this.checkBudget?.();
    if (++this.expansions > (this.limits.expansions ?? Infinity)) throw new EnvSplitError(`split-string expansion limit exceeded (${this.limits.expansions})`);
    if (this.work > (this.limits.work ?? Infinity)) throw new EnvSplitError(`split-string work limit exceeded (${this.limits.work})`);
  }

  tick(amount = 1): boolean {
    this.signal.throwIfAborted();
    this.checkBudget?.();
    this.work += amount;
    if (this.expansions && this.work > (this.limits.work ?? Infinity)) throw new EnvSplitError(`split-string work limit exceeded (${this.limits.work})`);
    return this.work >= this.nextYield;
  }

  async quote(value: string | Uint8Array): Promise<string> {
    this.signal.throwIfAborted();
    this.checkBudget?.();
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    let result = "'";
    for (let offset = 0; offset < bytes.length; offset += 4096) {
      if (offset) await this.pause();
      result += quoteEnvArgument(bytes.subarray(offset, offset + 4096)).slice(1, -1);
    }
    return result + "'";
  }

  async pause(): Promise<void> {
    await yieldTurn();
    this.signal.throwIfAborted();
    this.checkBudget?.();
    this.nextYield = this.work + 4096;
  }
}

async function splitString(source: string, environment: Readonly<Record<string, string>>, work: SplitWork, debug?: (message: string) => Promise<void>): Promise<ShellValue[]> {
  work.expansion();
  await work.account(source);
  const result: ShellValue[] = [];
  let parts: ShellValue[] = [];
  let active = false;
  let quote = "";
  const start = () => {
    if (!active) { work.argument(); active = true; }
  };
  const append = async (text: ShellValue) => {
    await work.account(typeof text === "string" ? text : shellValueBytes(text));
    start();
    parts.push(text);
  };
  const finish = () => {
    if (active) result.push(concatShellValues(parts));
    parts = [];
    active = false;
  };
  for (let index = 0; index < source.length;) {
    if (work.tick()) await work.pause();
    const character = String.fromCodePoint(source.codePointAt(index)!);
    if ((character === "'" || character === '"') && (!quote || character === quote)) {
      start();
      quote = quote ? "" : character;
      index++;
      continue;
    }
    if (!quote && /[ \t\n\r\v\f]/u.test(character)) {
      finish();
      index++;
      continue;
    }
    if (character === "#" && !active) break;
    if (character === "\\" && (quote !== "'" || source[index + 1] === "\\" || source[index + 1] === "'")) {
      const escaped = source[index + 1];
      if (escaped === undefined) throw new EnvSplitError("invalid backslash at end of string in -S");
      index += 2;
      if (escaped === "c") {
        if (quote === '"') throw new EnvSplitError("'\\c' must not appear in double-quoted -S string");
        break;
      }
      if (escaped === "_") {
        if (quote === '"') await append(" ");
        else finish();
        continue;
      }
      const controls: Readonly<Record<string, string>> = { f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
      if (Object.hasOwn(controls, escaped)) await append(controls[escaped]!);
      else if ('"#$\'\\'.includes(escaped)) await append(escaped);
      else throw new EnvSplitError(`invalid sequence '\\${escaped}' in -S`);
      continue;
    }
    if (character === "$" && quote !== "'") {
      let end = index + 2;
      if (source[index + 1] !== "{" || !/^[A-Za-z_]$/u.test(source[end] ?? "")) {
        throw new EnvSplitError(`only \${VARNAME} expansion is supported, error at: ${source.slice(index)}`);
      }
      while (/^[A-Za-z_0-9]$/u.test(source[end] ?? "")) {
        if (work.tick()) await work.pause();
        end++;
      }
      if (source[end] !== "}") throw new EnvSplitError(`only \${VARNAME} expansion is supported, error at: ${source.slice(index)}`);
      const name = source.slice(index + 2, end);
      if (Object.hasOwn(environment, name)) {
        const text = getEnvironmentValue(environment, name)!;
        await append(text);
        if (debug) await debug(`expanding ${"${"}${name}} into ${await work.quote(typeof text === "string" ? text : shellValueBytes(text))}\n`);
        if (work.tick(typeof text === "string" ? text.length : shellValueByteLength(text))) await work.pause();
      } else if (debug) await debug(`replacing ${"${"}${name}} with null string\n`);
      index = end + 1;
      continue;
    }
    await append(character);
    index += character.length;
  }
  if (quote) throw new EnvSplitError("no terminating quote in -S string");
  finish();
  return result;
}

async function splitBytes(source: Uint8Array, environment: Readonly<Record<string, string>>, work: SplitWork, debug?: (message: string) => Promise<void>): Promise<Uint8Array[]> {
  work.expansion();
  await work.account(source);
  const result: Uint8Array[] = [];
  let pending: number[] = [];
  let active = false;
  let quote = 0;
  const start = () => { if (!active) { work.argument(); active = true; } };
  const append = async (text: string | Uint8Array) => {
    await work.account(text);
    start();
    const bytes = typeof text === "string" ? encoder.encode(text) : text;
    for (let index = 0; index < bytes.length; index++) {
      if (index && index % 4096 === 0) await work.pause();
      pending.push(bytes[index]!);
    }
  };
  const finish = () => {
    if (active) result.push(Uint8Array.from(pending));
    pending = [];
    active = false;
  };
  const nameStart = (byte: number | undefined): boolean => byte !== undefined && (byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || byte === 95);
  for (let index = 0; index < source.length;) {
    if (work.tick()) await work.pause();
    const character = source[index]!;
    if ((character === 39 || character === 34) && (!quote || character === quote)) { start(); quote = quote ? 0 : character; index++; continue; }
    if (!quote && [32, 9, 10, 13, 11, 12].includes(character)) { finish(); index++; continue; }
    if (character === 35 && !active) break;
    if (character === 92 && (quote !== 39 || source[index + 1] === 92 || source[index + 1] === 39)) {
      const escaped = source[index + 1];
      if (escaped === undefined) throw new EnvSplitError("invalid backslash at end of string in -S");
      index += 2;
      if (escaped === 99) {
        if (quote === 34) throw new EnvSplitError("'\\c' must not appear in double-quoted -S string");
        break;
      }
      if (escaped === 95) { if (quote === 34) await append(Uint8Array.of(32)); else finish(); continue; }
      const controls: Readonly<Record<number, number>> = { 102: 12, 110: 10, 114: 13, 116: 9, 118: 11 };
      if (Object.hasOwn(controls, escaped)) await append(Uint8Array.of(controls[escaped]!));
      else if ([34, 35, 36, 39, 92].includes(escaped)) await append(Uint8Array.of(escaped));
      else throw new EnvSplitError(`invalid sequence '\\${String.fromCharCode(escaped)}' in -S`);
      continue;
    }
    if (character === 36 && quote !== 39) {
      let end = index + 2;
      if (source[index + 1] !== 123 || !nameStart(source[end])) throw new EnvSplitError(`only \${VARNAME} expansion is supported, error at: ${decoder.decode(source.subarray(index))}`);
      while (nameStart(source[end]) || source[end] !== undefined && source[end]! >= 48 && source[end]! <= 57) {
        if (work.tick()) await work.pause();
        end++;
      }
      if (source[end] !== 125) throw new EnvSplitError(`only \${VARNAME} expansion is supported, error at: ${decoder.decode(source.subarray(index))}`);
      const name = decoder.decode(source.subarray(index + 2, end));
      if (Object.hasOwn(environment, name)) {
        const value = getEnvironmentValue(environment, name)!;
        const text = typeof value === "string" ? value : shellValueBytes(value);
        await append(text);
        if (debug) await debug(`expanding ${"${"}${name}} into ${await work.quote(text)}\n`);
        if (work.tick(text.length)) await work.pause();
      } else if (debug) await debug(`replacing ${"${"}${name}} with null string\n`);
      index = end + 1;
      continue;
    }
    await append(source.subarray(index, index + 1));
    index++;
  }
  if (quote) throw new EnvSplitError("no terminating quote in -S string");
  finish();
  return result;
}

export async function parseEnvOptions(
  args: readonly string[], environment: Readonly<Record<string, string>>, signal: AbortSignal, argumentValues?: CommandArguments, limits: EnvSplitLimits = {},
  debug?: (message: string) => Promise<void>, checkBudget?: () => void,
): Promise<ParsedOptions & { readonly operandValues?: CommandArguments; readonly signalOptions?: EnvSignalOptions }> {
  const work = new SplitWork(signal, limits, checkBudget);
  const incoming = argumentValues === undefined ? createCommandArguments(args) : getCommandArguments({ args, argumentValues });
  const frames: { arguments: CommandArguments; offset: number }[] = [{ arguments: incoming, offset: 0 }];
  let currentValue: ShellValue = "";
  const next = (): string | undefined => {
    while (frames.length) {
      const frame = frames.at(-1)!;
      if (frame.offset < frame.arguments.args.length) {
        currentValue = frame.arguments.values[frame.offset]!;
        return frame.arguments.args[frame.offset++];
      }
      frames.pop();
    }
    return undefined;
  };
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  const operands: string[] = [];
  const operandValues: ShellValue[] = [];
  let signalOptions: EnvSignalOptions | undefined;
  const longOptions = new Map([
    ["help", "help"], ["version", "version"], ["argv0", "a"], ["ignore-environment", "i"], ["unset", "u"], ["null", "0"], ["chdir", "C"], ["split-string", "S"], ["debug", "v"],
    ["default-signal", "default-signal"], ["ignore-signal", "ignore-signal"], ["block-signal", "block-signal"], ["list-signal-handling", "list-signal-handling"],
  ]);
  const accept = async (key: string, content?: string, source: ShellValue = content ?? "") => {
    if (key === "default-signal" || key === "ignore-signal" || key === "block-signal") {
      signalOptions ??= { actions: new Map(), blocks: new Map() };
      setEnvSignalOption(signalOptions, key, content);
    } else if (key === "S") {
      const trace = flags.has("v") ? debug : undefined;
      const input = typeof source === "string" ? source : incoming.withValues([source]).bytes(0)!;
      const expanded = typeof input === "string" ? await splitString(input, environment, work, trace) : await splitBytes(input, environment, work, trace);
      const expandedArguments = incoming.withValues(expanded);
      if (trace && expanded.length) {
        await trace(`split -S:  ${await work.quote(input)}\n`);
        for (let index = 0; index < expanded.length; index++) await trace(`${index === 0 ? " into:    " : "     &    "}${await work.quote(expandedArguments.bytes(index)!)}\n`);
      }
      frames.push({ arguments: expandedArguments, offset: 0 });
    } else {
      flags.add(key);
      if (content !== undefined) {
        const entries = values.get(key) ?? [];
        entries.push(content);
        values.set(key, entries);
      }
    }
  };
  for (;;) {
    const argument = next();
    if (argument === undefined) break;
    const argumentValue = currentValue;
    const remainder = (offset: number): ShellValue => typeof argumentValue === "string" ? argumentValue.slice(offset) : incoming.withValues([incoming.withValues([argumentValue]).bytes(0)!.subarray(offset)]).values[0]!;
    if (work.tick(argument.length + 1)) await work.pause();
    if (argument === "--") break;
    if (argument === "-" || !argument.startsWith("-")) { operands.push(argument); operandValues.push(argumentValue); break; }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      let key = longOptions.get(name);
      if (name && !key) {
        const matches = [...longOptions.keys()].filter(option => option.startsWith(name));
        if (matches.length > 1) throw new UsageError(`option '${argument}' is ambiguous; possibilities: ${matches.map(option => `'--${option}'`).join(" ")}`);
        if (matches.length === 1) key = longOptions.get(matches[0]!);
      }
      if (!key) throw new UsageError(`unrecognized option '${argument}'`);
      const required = key === "a" || key === "u" || key === "C" || key === "S";
      const optional = key === "default-signal" || key === "ignore-signal" || key === "block-signal";
      if (!required && !optional && equals >= 0) throw new UsageError(`option '--${name}' does not take an argument`);
      const content = required ? equals < 0 ? next() : argument.slice(equals + 1) : optional && equals >= 0 ? argument.slice(equals + 1) : undefined;
      if (required && content === undefined) throw new UsageError(`option '--${name}' requires an argument`);
      await accept(key, content, key === "S" ? equals < 0 ? currentValue : remainder(equals + 1) : content);
      if (key === "help" || key === "version") { frames.length = 0; break; }
      continue;
    }
    for (let index = 1; index < argument.length; index++) {
      if (work.tick()) await work.pause();
      const key = argument[index]!;
      if (key !== "a" && key !== "i" && key !== "u" && key !== "0" && key !== "C" && key !== "S" && key !== "v") throw new UsageError(`invalid option -- '${key}'`);
      const required = key === "a" || key === "u" || key === "C" || key === "S";
      const attached = argument.slice(index + 1);
      const content = required ? attached || next() : undefined;
      if (required && content === undefined) throw new UsageError(`option requires an argument -- '${key}'`);
      await accept(key, content, key === "S" ? attached ? remainder(index + 1) : currentValue : content);
      if (required) break;
    }
  }
  for (;;) {
    const argument = next();
    if (argument === undefined) break;
    if (work.tick()) await work.pause();
    operands.push(argument);
    operandValues.push(currentValue);
  }
  if (operands[0] === "-") { flags.add("i"); operands.shift(); operandValues.shift(); }
  signal.throwIfAborted();
  checkBudget?.();
  return { flags, values, operands, ...(signalOptions === undefined ? {} : { signalOptions }), ...(argumentValues === undefined ? {} : { operandValues: incoming.withValues(operandValues) }) };
}
