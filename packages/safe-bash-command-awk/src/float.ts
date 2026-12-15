import {loadWasm} from "#awk-wasm";
import {latin1Text} from "safe-bash-io-engine/byte-encoding";
import {ProgramError} from "safe-bash-io-engine/commands/text-programs/shared";

interface Exports {
  memory: WebAssembly.Memory;
  awk_bitwise_pair(operation: number, left: number, right: number): number;
  awk_operands(length: number): number;
  awk_bitwise(operation: number, values: number, length: number): number;
  awk_operands_destroy(values: number, length: number): void;
  awk_counter(value: number): bigint;
  awk_arithmetic(operator: number, left: number, right: number): number;
  awk_format(value: number, conversion: number, precision: number, flags: number, width: number): number;
  awk_data(value: number): number;
  awk_length(value: number): number;
  awk_destroy(value: number): void;
  awk_input(length: number): number;
  awk_strtonum(value: number): number;
  awk_decode_string(value: number): number;
  awk_scan_format(value: number, offset: number, output: number): number;
  awk_scan_width(value: number, offset: number, output: number): number;
  awk_field_range(skip: number, width: number, offset: number, length: number, output: number): number;
  awk_number(value: number, length: number, numeric: number): number;
}

let instance: Exports | undefined;
let admission: ((length: number) => boolean) | undefined;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function* fieldWidths(source: string) {
  const wasm = runtime();
  const input = wasm.awk_input(source.length);
  let output = 0;
  try {
    output = wasm.awk_operands(3);
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.awk_data(input), source.length);
    for (let index = 0; index < source.length; index++) {
      const byte = source.charCodeAt(index);
      bytes[index] = byte < 128 ? byte : 255;
    }
    let offset = 0;
    for (;;) {
      const status = wasm.awk_scan_width(input, offset, output);
      if (status === 1) return;
      if (status === 2) throw new ProgramError("invalid FIELDWIDTHS value");
      const values = new Float64Array(wasm.memory.buffer, output, 3);
      offset = values[0]!;
      yield [values[1]!, values[2]!] as const;
    }
  } finally {
    if (output) wasm.awk_operands_destroy(output, 3);
    wasm.awk_destroy(input);
  }
}

export function* fixedFields(widths: readonly number[], length: number) {
  if (!length || !widths.length) return;
  const wasm = runtime();
  const output = wasm.awk_operands(2);
  try {
    let offset = 0;
    for (let index = 0; index < widths.length; index += 2) {
      if (!wasm.awk_field_range(widths[index]!, widths[index + 1]!, offset, length, output)) return;
      const values = new Float64Array(wasm.memory.buffer, output, 2);
      offset = values[1]!;
      yield [values[0]!, offset] as const;
    }
  } finally { wasm.awk_operands_destroy(output, 2); }
}

function runtime(): Exports {
  return instance ??= new WebAssembly.Instance(loadWasm(), {
    env: {admit: (length: number) => admission?.(length >>> 0) ?? false},
  }).exports as unknown as Exports;
}

export function counter(value: number): bigint {
  if (Number.isSafeInteger(value)) return BigInt(value);
  return runtime().awk_counter(value);
}

export function arithmetic(operator: string, left: number, right: number): number {
  if ((operator === "/" || operator === "%") && right === 0) throw new ProgramError("division by zero");
  return runtime().awk_arithmetic(operator.charCodeAt(0), left, right);
}

export function strtonum(value: string): number {
  const wasm = runtime();
  const bytes = encoder.encode(value);
  const pointer = wasm.awk_input(bytes.length);
  try {
    new Uint8Array(wasm.memory.buffer, wasm.awk_data(pointer), bytes.length).set(bytes);
    return wasm.awk_strtonum(pointer);
  } finally { wasm.awk_destroy(pointer); }
}

export function parseNumber(value: string): {number: number; numeric: boolean} {
  const wasm = runtime();
  // Reserve UTF-8's maximum width per code unit plus the classification output byte.
  const capacity = value.length * 3 + 1;
  const pointer = wasm.awk_input(capacity);
  try {
    const data = wasm.awk_data(pointer);
    const {written} = encoder.encodeInto(value, new Uint8Array(wasm.memory.buffer, data, capacity - 1));
    const number = wasm.awk_number(pointer, written, data + written);
    const numeric = new Uint8Array(wasm.memory.buffer, data + written, 1)[0] !== 0;
    // Keep a NaN in a tagged closure slot so V8 preserves its sign.
    return Number.isNaN(number) ? {get number() { return number; }, numeric} : {number, numeric};
  } finally { wasm.awk_destroy(pointer); }
}

export function formatNumber(value: number, precision: number | undefined, conversion: string, flags: string, width: number, admit: (length: number) => void): string {
  const wasm = runtime();
  const previous = admission;
  let failure: {error: unknown} | undefined;
  // Return a failure to Rust so its owned buffers are released before rethrowing.
  admission = length => {
    try { admit(length); return true; }
    catch (error) { failure = {error}; return false; }
  };
  let pointer = 0;
  try {
    let bits = 0;
    for (let index = 0; index < 5; index++) if (flags.includes("-+ #0"[index]!)) bits |= 1 << index;
    pointer = wasm.awk_format(value, conversion.charCodeAt(0), precision ?? -1, bits, width);
    if (!pointer) {
      if (failure) throw failure.error;
      throw new ProgramError("text buffer limit exceeded");
    }
    return decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.awk_data(pointer), wasm.awk_length(pointer)));
  } finally {
    if (pointer) wasm.awk_destroy(pointer);
    admission = previous;
  }
}

export function bitwise(name: string, values: readonly number[]): number {
  const wasm = runtime();
  let result: number;
  if (values.length <= 2) {
    result = wasm.awk_bitwise_pair(name.charCodeAt(0), values[0]!, values[1] ?? 0);
  } else {
    const pointer = wasm.awk_operands(values.length);
    try {
      new Float64Array(wasm.memory.buffer, pointer, values.length).set(values);
      result = wasm.awk_bitwise(name.charCodeAt(0), pointer, values.length);
    } finally { wasm.awk_operands_destroy(pointer, values.length); }
  }
  if (Number.isNaN(result)) throw new ProgramError(`invalid argument in '${name}'`);
  return result;
}

/** Decode AWK byte-string escapes. */
export function decodeString(source: string): string {
  if (!source.includes("\\")) return source;
  const wasm = runtime();
  const input = wasm.awk_input(source.length);
  let output = 0;
  try {
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.awk_data(input), source.length);
    for (let index = 0; index < source.length; index++) bytes[index] = source.charCodeAt(index);
    output = wasm.awk_decode_string(input);
    return latin1Text(new Uint8Array(wasm.memory.buffer, wasm.awk_data(output), wasm.awk_length(output)));
  } finally {
    if (output) wasm.awk_destroy(output);
    wasm.awk_destroy(input);
  }
}

export function* formatFields(source: string) {
  let offset = source.indexOf("%");
  if (offset < 0) return;
  const wasm = runtime();
  const input = wasm.awk_input(source.length);
  let output = 0;
  try {
    output = wasm.awk_operands(8);
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.awk_data(input), source.length);
    for (let index = 0; index < source.length; index++) {
      const byte = source.charCodeAt(index);
      bytes[index] = byte < 128 ? byte : 255;
    }
    let positional: boolean | undefined;
    while (offset >= 0) {
      if (source[offset + 1] === "%") {
        yield {start: offset, end: offset + 2, flags: "", width: 0, precision: undefined, conversion: "%"};
        offset = source.indexOf("%", offset + 2);
        continue;
      }
      const status = wasm.awk_scan_format(input, offset, output);
      if (status === 1) throw new ProgramError(`unsupported format near '${source.slice(offset)}'`);
      if (status === 2) throw new ProgramError("excessive format width or precision");
      const [end, flagsStart, flagsEnd, widthPosition, precisionPosition, position, width, precision] = new Float64Array(wasm.memory.buffer, output, 8);
      const indexed = position !== 0;
      if (positional !== undefined && positional !== indexed || indexed && (width === -1 && !widthPosition || precision === -1 && !precisionPosition)) {
        throw new ProgramError("must use positional arguments on all formats or none");
      }
      positional = indexed;
      yield {start: offset, end: end!, flags: source.slice(flagsStart, flagsEnd), position, widthPosition, precisionPosition,
        width: width === -1 ? "*" as const : width!,
        precision: precision === -2 ? undefined : precision === -1 ? "*" as const : precision!,
        conversion: source[end! - 1]!};
      offset = source.indexOf("%", end);
    }
  } finally {
    if (output) wasm.awk_operands_destroy(output, 8);
    wasm.awk_destroy(input);
  }
}
