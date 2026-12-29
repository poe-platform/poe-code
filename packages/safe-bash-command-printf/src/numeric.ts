import type { numericLocale } from "./locale.js";
import { loadWasm } from "#printf-wasm";
import { UsageError } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";

interface Exports {
  memory: WebAssembly.Memory;
  printf_locale(request: number, decimal: number, thousands: number, primary: number, secondary: number): void;
  printf_new(): number;
  printf_destroy(request: number): void;
  printf_input(request: number): number;
  printf_data(request: number): number;
  printf_length(request: number): number;
  printf_integer_start(request: number, unsigned: number): void;
  printf_integer_push(request: number, length: number): number;
  printf_integer_value(request: number): bigint;
  printf_integer_error(request: number): number;
  printf_quoted_number(request: number, length: number, utf8: number): number;
  printf_quote_start(request: number, utf8: number, style: number): void;
  printf_quote_rewind(request: number): void;
  printf_quote_scan(request: number, length: number): number;
  printf_quote_render(request: number, length: number, finalPiece: number): number;
  printf_wide_start(request: number, total: number, character: number, take: number): void;
  printf_wide_push(request: number, length: number): number;
  printf_wide_end(request: number): number;
  printf_wide_characters(request: number): number;
  printf_format_integer(request: number, value: bigint, flags: number, conversion: number, precision: number, width: number): number;
  printf_float_push(request: number, length: number): void;
  printf_format(request: number, flags: number, conversion: number, precision: number, width: number): number;
}

let runtime: Exports | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function quotedNumber(bytes: Uint8Array, utf8: boolean): number {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    const piece = bytes.subarray(0, 6);
    new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), piece.length).set(piece);
    return wasm.printf_quoted_number(request, piece.length, Number(utf8));
  } finally { wasm.printf_destroy(request); }
}

export async function widePrintf(bytes: Uint8Array, character: boolean, precision: number | undefined, signal: AbortSignal): Promise<{ bytes: Uint8Array; characters: number }> {
  signal.throwIfAborted();
  const take = Math.min(character ? 1 : bytes.length, precision ?? (character ? 1 : bytes.length));
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    wasm.printf_wide_start(request, bytes.length, Number(character), take);
    for (let offset = 0; offset < bytes.length;) {
      if (offset) await yieldTurn(signal);
      const piece = bytes.subarray(offset, offset + 1030);
      new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300).set(piece);
      const used = wasm.printf_wide_push(request, piece.length);
      if (!used) break;
      offset += used;
    }
    const characters = wasm.printf_wide_characters(request);
    return {bytes: character && !bytes.length && characters ? Uint8Array.of(0)
      : bytes.subarray(0, wasm.printf_wide_end(request)), characters};
  } finally { wasm.printf_destroy(request); }
}

export class RustQuoter {
  readonly #wasm: Exports;
  #request: number;

  constructor(utf8: boolean, style: "backslash" | "single" | "double" | "key") {
    this.#wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
    this.#request = this.#wasm.printf_new();
    this.#wasm.printf_quote_start(this.#request, Number(utf8), {backslash: 0, single: 1, double: 2, key: 3}[style]);
  }

  #input(bytes: Uint8Array): number {
    if (!this.#request) throw new Error("Quoter is closed");
    const piece = bytes.subarray(0, 1028);
    new Uint8Array(this.#wasm.memory.buffer, this.#wasm.printf_input(this.#request), piece.length).set(piece);
    return piece.length;
  }

  scan(bytes: Uint8Array): number {
    return this.#wasm.printf_quote_scan(this.#request, this.#input(bytes));
  }

  render(bytes: Uint8Array): {read: number; bytes: Uint8Array} {
    const length = this.#input(bytes);
    const read = this.#wasm.printf_quote_render(this.#request, length, Number(length === bytes.length));
    return {read, bytes: new Uint8Array(this.#wasm.memory.buffer, this.#wasm.printf_data(this.#request), this.#wasm.printf_length(this.#request)).slice()};
  }

  rewind(): void {
    if (!this.#request) throw new Error("Quoter is closed");
    this.#wasm.printf_quote_rewind(this.#request);
  }

  close(): void {
    if (this.#request) this.#wasm.printf_destroy(this.#request);
    this.#request = 0;
  }
}

export async function quotePrintf(bytes: Uint8Array, utf8: boolean, signal: AbortSignal, alternate = false): Promise<Uint8Array> {
  signal.throwIfAborted();
  const quoter = new RustQuoter(utf8, alternate ? "single" : "backslash");
  try {
    for (let offset = 0; offset < bytes.length;) {
      if (offset) await yieldTurn(signal);
      offset += quoter.scan(bytes.subarray(offset));
    }
    const chunks: Uint8Array[] = [];
    let total = 0, offset = 0;
    do {
      if (offset) await yieldTurn(signal);
      const result = quoter.render(bytes.subarray(offset));
      offset += result.read;
      chunks.push(result.bytes);
      total += result.bytes.length;
    } while (offset < bytes.length);
    const output = new Uint8Array(total);
    offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  } finally { quoter.close(); }
}

// Wasm uses an unsigned i32 width and a signed i32 precision (-1 means omitted).
export function formatInteger(value: bigint, conversion: string, precision: number | undefined, flags: string, width: number, locale?: ReturnType<typeof numericLocale>): string {
  if (!Number.isSafeInteger(width) || width < 0 || width > 0xffff_ffff ||
    (precision !== undefined && (!Number.isSafeInteger(precision) || precision < 0 || precision > 0x7fff_ffff))) {
    throw new UsageError("format width or precision is too large");
  }
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    if (locale) setLocale(wasm, request, locale);
    const bytes = encoder.encode(flags);
    new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300).set(bytes);
    const status = wasm.printf_format_integer(request, value, bytes.length, conversion.charCodeAt(0), precision ?? -1, width);
    const text = decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.printf_data(request), wasm.printf_length(request)));
    if (status) throw new UsageError(text);
    return text;
  } finally { wasm.printf_destroy(request); }
}

export function formatFloat(operand: string, conversion: string, precision: number | undefined, flags: string, width: number, locale?: ReturnType<typeof numericLocale>): { text: string; error?: string } {
  // Reject before Wasm's i32 coercion can wrap a large JavaScript number.
  if (!Number.isSafeInteger(width) || width < 0 || width > 0xffff_ffff) throw new UsageError("format width or precision is too large");
  if (precision !== undefined && (!Number.isSafeInteger(precision) || precision < 0 || precision > 0x7fff_ffff)) throw new UsageError("floating-point precision is too large");
  const flagBytes = encoder.encode(flags);
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    if (locale) setLocale(wasm, request, locale);
    for (let offset = 0; offset < operand.length;) {
      const input = new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300);
      const {read, written} = encoder.encodeInto(operand.slice(offset), input);
      offset += read;
      wasm.printf_float_push(request, written);
    }
    new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300).set(flagBytes);
    const status = wasm.printf_format(request, flagBytes.length, conversion.charCodeAt(0), precision ?? -1, width);
    const text = decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.printf_data(request), wasm.printf_length(request)));
    if (status === 3) throw new UsageError(text);
    return { text, ...(status ? { error: status === 2 ? "Numerical result out of range" : "invalid number" } : {}) };
  } finally { wasm.printf_destroy(request); }
}

export function printfInteger(token: string, unsigned: boolean): { value: bigint; error?: string } {
  if (token.startsWith("'") || token.startsWith('"')) return { value: BigInt(token.codePointAt(1) ?? 0) };
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    wasm.printf_integer_start(request, Number(unsigned));
    const input = new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300);
    for (let offset = 0; offset < token.length;) {
      const {read, written} = encoder.encodeInto(token.slice(offset), input);
      offset += read;
      if (wasm.printf_integer_push(request, written)) break;
    }
    const parsed = wasm.printf_integer_value(request);
    const value = unsigned ? BigInt.asUintN(64, parsed) : parsed;
    const status = wasm.printf_integer_error(request);
    return {value, ...(status ? {error: status === 2 ? "Numerical result out of range" : status === 3 ? "value not completely converted" : "invalid number"} : {})};
  } finally { wasm.printf_destroy(request); }
}

function setLocale(wasm: Exports, request: number, locale: ReturnType<typeof numericLocale>): void {
  const decimal = encoder.encode(locale.decimal);
  const thousands = encoder.encode(locale.thousands);
  const input = new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300);
  input.set(decimal);
  input.set(thousands, decimal.length);
  wasm.printf_locale(request, decimal.length, thousands.length, locale.groups[0]!, locale.groups[1] ?? locale.groups[0]!);
}
