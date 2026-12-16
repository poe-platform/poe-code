import { loadWasm } from "#numfmt-wasm";

export type Rounding = "up" | "down" | "from-zero" | "towards-zero" | "nearest";
export type Binary = Uint8Array;

interface Exports {
  memory: WebAssembly.Memory;
  numfmt_new(): number;
  numfmt_destroy(request: number): void;
  numfmt_input(request: number, length: number): number;
  numfmt_integer_option(request: number, header: boolean): void;
  numfmt_unit(request: number): void;
  numfmt_fields(request: number, maxRanges: number): void;
  numfmt_decimal(request: number, decimalLength: number, thousandsLength: number): void;
  numfmt_suffix(request: number, length: number, mode: number, separator: number): void;
  numfmt_format(request: number): void;
  numfmt_data(request: number): number;
  numfmt_length(request: number): number;
  numfmt_parse(request: number, integral: number, fraction: number, precision: number, negative: boolean): void;
  numfmt_scale(request: number, base: number, exponent: number, from: bigint, to: bigint): void;
  numfmt_describe(request: number): void;
  numfmt_render(request: number, precision: bigint, explicit: boolean, inputPrecision: number, base: number, rounding: number, grouped: boolean, trace: boolean): void;
}

let runtime: Exports | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function run(input: Uint8Array, action: (wasm: Exports, request: number) => void): Uint8Array {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.numfmt_new();
  try {
    const pointer = wasm.numfmt_input(request, input.length);
    new Uint8Array(wasm.memory.buffer, pointer, input.length).set(input);
    action(wasm, request);
    return new Uint8Array(wasm.memory.buffer, wasm.numfmt_data(request), wasm.numfmt_length(request)).slice();
  } finally {
    wasm.numfmt_destroy(request);
  }
}

export function parseNumber(integral: string, fraction = "", precision = 0, negative = false): Binary {
  return run(encoder.encode(integral + fraction), (wasm, request) => wasm.numfmt_parse(request, integral.length, fraction.length, precision, negative));
}

export function parseDecimal(input: Uint8Array, decimalPoint = ".", thousands = ""): { value: Binary; error: number; loss: boolean; end: number; precision: number; work: number } {
  const source = new Uint8Array(decimalPoint.length + thousands.length + input.length);
  for (let index = 0; index < decimalPoint.length; index++) source[index] = decimalPoint.charCodeAt(index);
  for (let index = 0; index < thousands.length; index++) source[decimalPoint.length + index] = thousands.charCodeAt(index);
  source.set(input, decimalPoint.length + thousands.length);
  const bytes = run(source, (wasm, request) => wasm.numfmt_decimal(request, decimalPoint.length, thousands.length));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { value: bytes.subarray(0, 21), error: bytes[21]!, loss: bytes[22] !== 0,
    end: view.getUint32(23, true), precision: view.getUint32(27, true), work: view.getUint32(31, true) };
}

export function integerOption(input: Uint8Array, header: boolean): bigint {
  const bytes = run(input, (wasm, request) => wasm.numfmt_integer_option(request, header));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return header ? view.getBigUint64(0, true) : view.getBigInt64(0, true);
}

export function unitSize(text: string): bigint {
  const bytes = run(encoder.encode(text), (wasm, request) => wasm.numfmt_unit(request));
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
}

export function parseSuffix(source: Uint8Array, length: number, mode: number, separator?: Uint8Array): {error: number; resetPrecision: boolean; power: number; base: number; end: number} {
  const input = separator === undefined ? source : new Uint8Array(separator.length + source.length);
  if (separator !== undefined) {
    input.set(separator);
    input.set(source, separator.length);
  }
  const bytes = run(input, (wasm, request) => wasm.numfmt_suffix(request, length, mode, separator?.length ?? -1));
  if (bytes[0]) return {error: bytes[0], resetPrecision: false, power: 0, base: 0, end: 0};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {error: 0, resetPrecision: bytes[1] !== 0, power: bytes[2]!, base: view.getUint32(3, true), end: view.getUint32(7, true)};
}

export function parseFields(input: Uint8Array, maxRanges: number): Uint8Array {
  return run(input, (wasm, request) => wasm.numfmt_fields(request, Math.min(maxRanges, 0xffff_ffff)));
}

export function parseFormat(input: Uint8Array): {error: number; width: bigint; zero: boolean; grouping: boolean; precision: bigint | undefined; prefix: number; suffix: number} {
  const bytes = run(input, (wasm, request) => wasm.numfmt_format(request));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {error: bytes[0]!, width: view.getBigInt64(4, true), zero: bytes[1] !== 0, grouping: bytes[2] !== 0,
    precision: bytes[3] ? view.getBigUint64(12, true) : undefined, prefix: view.getUint32(20, true), suffix: view.getUint32(24, true)};
}

export function scaleNumber(value: Binary, base: number, exponent: number, from = 1n, to = 1n): Binary {
  return run(value, (wasm, request) => wasm.numfmt_scale(request, base, exponent, from, to));
}

export function describeNumber(value: Binary): { fixed: string; general: string; uppercase: string } {
  const [fixed, general, uppercase] = decoder.decode(run(value, (wasm, request) => wasm.numfmt_describe(request))).split("\0");
  return { fixed: fixed!, general: general!, uppercase: uppercase! };
}

export function formatNumber(value: Binary, precision: bigint | undefined, inputPrecision: number, base: number, rounding: Rounding, grouped = false, trace = false): { error: number; power: number; scaledPower: number; text: string; printed: string; scaled: string } {
  const method = ["up", "down", "from-zero", "towards-zero", "nearest"].indexOf(rounding);
  const bytes = run(value, (wasm, request) => wasm.numfmt_render(request, precision ?? 0n, precision !== undefined, inputPrecision, base, method, grouped, trace));
  const [text, printed, scaled] = decoder.decode(bytes.subarray(3)).split("\0");
  return { error: bytes[0]!, power: bytes[1]!, scaledPower: bytes[2]!, text: text!, printed: printed ?? "", scaled: scaled ?? "" };
}
