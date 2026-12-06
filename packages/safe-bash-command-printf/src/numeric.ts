import { loadWasm } from "#printf-wasm";
import { UsageError } from "safe-bash-contracts/diagnostics";

interface Exports {
  memory: WebAssembly.Memory;
  printf_new(): number;
  printf_destroy(request: number): void;
  printf_input(request: number): number;
  printf_data(request: number): number;
  printf_length(request: number): number;
  printf_integer_start(request: number, unsigned: number): void;
  printf_integer_push(request: number, length: number): number;
  printf_integer_value(request: number): bigint;
  printf_integer_error(request: number): number;
  printf_format_integer(request: number, value: bigint, flags: number, conversion: number, precision: number, width: number): number;
  printf_format(request: number, length: number, flags: number, conversion: number, precision: number, width: number): number;
}

let runtime: Exports | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function formatInteger(value: bigint, conversion: string, precision: number | undefined, flags: string, width: number): string {
  if (!Number.isSafeInteger(width) || width < 0 || width > 1_000_000 ||
    (precision !== undefined && (!Number.isSafeInteger(precision) || precision < 0 || precision > 1000))) {
    throw new UsageError("format width or precision is too large");
  }
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    const bytes = encoder.encode(flags);
    new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300).set(bytes);
    const status = wasm.printf_format_integer(request, value, bytes.length, conversion.charCodeAt(0), precision ?? -1, width);
    const text = decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.printf_data(request), wasm.printf_length(request)));
    if (status) throw new UsageError(text);
    return text;
  } finally { wasm.printf_destroy(request); }
}

export function formatFloat(operand: string, conversion: string, precision: number | undefined, flags: string, width: number): { text: string; error?: string } {
  // Reject before Wasm's i32 coercion can wrap a large JavaScript number.
  if (!Number.isSafeInteger(width) || width < 0 || width > 1_000_000) throw new UsageError("format width or precision is too large");
  if (precision !== undefined && (!Number.isSafeInteger(precision) || precision < 0 || precision > 100)) throw new UsageError("floating-point precision is too large");
  let start = 0, end = operand.length;
  while (start < end && " \t\n\r\v\f".includes(operand[start]!)) start++;
  while (end > start && " \t\n\r\v\f".includes(operand[end - 1]!)) end--;
  const token = end - start > 4096 ? "" : operand.slice(start, end) + (end < operand.length ? " " : "");
  const bytes = encoder.encode(token);
  const flagBytes = encoder.encode(flags);
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.printf_new();
  try {
    const input = new Uint8Array(wasm.memory.buffer, wasm.printf_input(request), 12300);
    input.set(bytes);
    input.set(flagBytes, bytes.length);
    const status = wasm.printf_format(request, bytes.length, flagBytes.length, conversion.charCodeAt(0), precision ?? -1, width);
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
