import { latin1Text } from "../../../byte-encoding.js";
import { commandRuntimeIdentity } from "../../../contracts/command.js";
import { FsError } from "../../../contracts/errors.js";
import { concatShellValues, shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "../../../contracts/value.js";
import { yieldTurn } from "../../../contracts/yield.js";
import type { ShellExtension, ShellExtensionContext, ShellIndexedWriter, ShellInputBorrow } from "../../extensions.js";
import type { RawRecord } from "../../input.js";
import { mapfileHelp, mapfileSynopsis } from "../../mapfile-help.js";

export interface MapfileOptions {
  array: string;
  clear: boolean;
  count: number;
  delimiter: number;
  descriptor: number;
  origin: number;
  quantum: number;
  skip: number;
  trim: boolean;
  callback?: ShellValue;
}

export class MapfileArgumentError extends Error {
  constructor(readonly detail: ShellValue, readonly status: number, readonly usage = false) {
    super(shellValueText(detail));
    this.name = "MapfileArgumentError";
  }
}

function decimal(text: string, maximum: number): number | undefined {
  let start = 0;
  let end = text.length;
  while (start < end && " \t\n\r\v\f".includes(text[start]!)) start++;
  while (end > start && " \t\n\r\v\f".includes(text[end - 1]!)) end--;
  const beginning = start;
  if (text[start] === "+" || text[start] === "-") start++;
  if (start >= end) return undefined;
  for (let index = start; index < end; index++) if (text[index]! < "0" || text[index]! > "9") return undefined;
  const value = Number(text.slice(beginning, end));
  return Number.isInteger(value) && value >= 0 && value <= maximum ? value || 0 : undefined;
}

export async function parseMapfileArguments(args: readonly ShellValue[], selectDescriptor: (descriptor: number) => Promise<void>): Promise<MapfileOptions | "help"> {
  const options: MapfileOptions = { array: "MAPFILE", clear: true, count: 0, delimiter: 10, descriptor: 0, origin: 0, quantum: 5000, skip: 0, trim: false };
  let offset = 0;
  while (offset < args.length) {
    const argument = args[offset]!;
    const bytes = shellValueBytes(argument);
    const text = shellValueText(argument);
    if (text === "--help") return "help";
    if (text === "--") { offset++; break; }
    if (bytes[0] !== 45 || bytes.length === 1) break;
    offset++;
    for (let index = 1; index < bytes.length; index++) {
      const flag = String.fromCharCode(bytes[index]!);
      if (flag === "t") { options.trim = true; continue; }
      if (!"dnOsuCc".includes(flag)) throw new MapfileArgumentError(concatShellValues(["-", bytes[index]! < 128 ? flag : shellValueFromBytes(bytes.subarray(index, index + 1)), ": invalid option"]), 2, true);
      let value: ShellValue;
      if (index + 1 < bytes.length) value = typeof argument === "string" ? argument.slice(index + 1) : shellValueFromBytes(bytes.subarray(index + 1));
      else if (offset < args.length) value = args[offset++]!;
      else throw new MapfileArgumentError(`-${flag}: option requires an argument`, 2, true);
      if (flag === "d") options.delimiter = shellValueBytes(value)[0] ?? 0;
      else if (flag === "C") options.callback = value;
      else {
        const number = decimal(shellValueText(value), flag === "u" ? 2147483647 : 4294967295);
        if (number === undefined || flag === "c" && number === 0) {
          const detail = flag === "u" ? "file descriptor specification" : flag === "O" ? "array origin" : flag === "c" ? "callback quantum" : "line count";
          throw new MapfileArgumentError(concatShellValues([value, `: invalid ${detail}`]), 1);
        }
        if (flag === "u") { options.descriptor = number; await selectDescriptor(number); }
        else if (flag === "n") options.count = number;
        else if (flag === "O") { options.origin = number; options.clear = false; }
        else if (flag === "s") options.skip = number;
        else options.quantum = number;
      }
      break;
    }
  }
  const name = args[offset];
  if (name !== undefined) {
    const bytes = shellValueBytes(name);
    if (!bytes.length) throw new MapfileArgumentError("empty array variable name", 2);
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index]!;
      if (byte !== 95 && !(byte >= 65 && byte <= 90) && !(byte >= 97 && byte <= 122) && !(index > 0 && byte >= 48 && byte <= 57)) throw new MapfileArgumentError(concatShellValues(["`", name, "': not a valid identifier"]), 1);
    }
    options.array = shellValueText(name);
  }
  return options;
}

async function callbackSource(callback: ShellValue, index: number, line: Uint8Array, signal: AbortSignal): Promise<ShellValue> {
  signal.throwIfAborted();
  let quotes = 0;
  for (let offset = 0; offset < line.length; offset++) {
    if (line[offset] === 39) quotes++;
    if ((offset + 1) % 4096 === 0) await yieldTurn(signal);
  }
  const quoted = new Uint8Array(line.length + quotes * 3 + 2);
  let offset = 0;
  quoted[offset++] = 39;
  for (let position = 0; position < line.length; position++) {
    const byte = line[position]!;
    if (byte === 39) { quoted[offset++] = 39; quoted[offset++] = 92; quoted[offset++] = 39; }
    quoted[offset++] = byte;
    if ((position + 1) % 4096 === 0) await yieldTurn(signal);
  }
  quoted[offset] = 39;
  const separator = ` ${index | 0} `;
  const callbackLength = shellValueByteLength(callback);
  const capacity = callbackLength + quoted.length + 10 + 3;
  const remaining = capacity - 1 - callbackLength - separator.length;
  return concatShellValues([callback, separator, shellValueFromBytes(quoted.subarray(0, remaining))]);
}

async function execute(context: ShellExtensionContext): Promise<number> {
  const inputOwner: { input?: ShellInputBorrow } = {};
  let writer: ShellIndexedWriter | undefined;
  let record: RawRecord | undefined;
  let closed = false;
  let completion: Promise<void> | undefined;
  const operation: { work?: Promise<number> } = {};
  const check = (): void => { context.signal.throwIfAborted(); if (closed) throw new Error("Mapfile invocation is closed"); };
  const retire = async (): Promise<void> => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => record?.release()),
      Promise.resolve().then(() => writer?.close()),
      Promise.resolve().then(() => inputOwner.input?.release()),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  };
  const close = (): Promise<void> => {
    closed = true;
    return completion ??= (async () => {
      let failure: { reason: unknown } | undefined;
      try { await retire(); } catch (reason) { failure = { reason }; }
      await Promise.allSettled([operation.work]);
      try { await retire(); } catch (reason) { failure ??= { reason }; }
      if (failure) throw failure.reason;
    })();
  };
  context.registerCleanup(close);
  const validateDescriptor = async (descriptor: number): Promise<void> => {
    check();
    try { context.input.validateOpen(descriptor); }
    catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof FsError && error.code === "EBADF") throw new MapfileArgumentError(`${descriptor}: invalid file descriptor: Bad file descriptor`, 1);
      throw error;
    }
    check();
  };
  const work = Promise.resolve().then(async () => {
    try {
      check();
      const options = await parseMapfileArguments(context.argumentValues, validateDescriptor);
      check();
      if (options === "help") {
        await context.stdout.write(new TextEncoder().encode(mapfileHelp(context.command)));
        return 2;
      }
      const binding = context.bindings.describe(options.array);
      if (binding.kind === "associative") throw new MapfileArgumentError(`${options.array}: not an indexed array`, 1);
      if (binding.readonly) {
        await context.diagnostic(`${options.array}: readonly variable`);
        return 1;
      }
      if (binding.assignable === false) return 1;
      writer = await context.bindings.openIndexed(options.array, { clear: options.clear });
      check();
      try {
        inputOwner.input = context.input.borrow(options.descriptor);
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EBADF") return 0;
        throw error;
      }
      check();
      let reads = 0;
      let skipped = 0;
      let index = options.origin;
      let count = 1;
      const release = (): void | Promise<void> => {
        if (record?.releaseSync) { record.releaseSync(); record = undefined; }
        else return record?.release().then(() => { record = undefined; });
      };
      while (true) {
        if (++reads % 128 === 0) await yieldTurn(context.signal);
        check();
        let incoming: RawRecord;
        try {
          inputOwner.input ??= context.input.borrow(options.descriptor);
          incoming = inputOwner.input.tryRecordSync?.({ delimiter: options.delimiter })
            ?? await inputOwner.input.record({ delimiter: options.delimiter });
        }
        catch (error) { context.signal.throwIfAborted(); if (error instanceof FsError) break; throw error; }
        record = incoming;
        check();
        if (incoming.reason === "eof" && shellValueByteLength(incoming.shellValue) === 0) break;
        if (skipped < options.skip) {
          skipped++;
          const pending = release();
          if (pending) await pending;
          continue;
        }
        const bytes = shellValueBytes(record!.shellValue);
        const nul = bytes.indexOf(0);
        let length = nul < 0 ? bytes.length : nul;
        if (options.trim && length && bytes[length - 1] === options.delimiter) length--;
        const line = bytes.subarray(0, length);
        if (options.callback !== undefined && count !== 0 && count % options.quantum === 0) {
          const source = await callbackSource(options.callback, index, line, context.signal);
          check();
          await context.evaluate(source, { name: "stdin" });
          check();
        }
        let lineValue: ShellValue;
        if (line.length <= 512) {
          let isAscii = true;
          for (let k = 0; k < line.length; k++) {
            if (line[k]! >= 128) {
              isAscii = false;
              break;
            }
          }
          lineValue = isAscii
            ? latin1Text(line)
            : shellValueFromBytes(line);
        } else {
          lineValue = shellValueFromBytes(line);
        }
        if (!writer.trySetSync?.(index, lineValue)) await writer.set(index, lineValue);
        check();
        const pending = release();
        if (pending) await pending;
        if (options.callback !== undefined && count !== 0 && count % options.quantum === 0) {
          await inputOwner.input?.release();
          delete inputOwner.input;
        }
        count = (count + 1) >>> 0;
        if (options.count && count > options.count) break;
        index = (index + 1) >>> 0;
      }
      return 0;
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof MapfileArgumentError)) throw error;
      check();
      await context.diagnostic(concatShellValues([`${context.command}: `, error.detail]));
      if (error.usage) await context.stderr.write(new TextEncoder().encode(`${context.command}: usage: ${context.command} ${mapfileSynopsis}\n`));
      return error.status;
    }
  });
  operation.work = work;
  let result = 1;
  let failure: { reason: unknown } | undefined;
  try { result = await work; } catch (reason) { failure = { reason }; }
  try { await close(); } catch (reason) { failure ??= { reason }; }
  context.signal.throwIfAborted();
  if (failure) throw failure.reason;
  return result;
}

export function mapfileExtension(options: { readonly replace?: boolean } = {}): ShellExtension {
  const { replace = true } = options;
  if (typeof replace !== "boolean") throw new TypeError("mapfile replace must be boolean");
  return { name: "mapfile", runtimeIdentity: commandRuntimeIdentity, syntax: { arrayKeys: true }, create: () => ({ builtins: [{ name: "mapfile", execute, replace }, { name: "readarray", execute, replace }] }) };
}
