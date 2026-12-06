import { shellValueByteLength, shellValueBytes, shellValueFromBytes, type ShellValue, type ValueAllocation } from "../contracts/value.js";
import { scanString, stringCheckpoint, type StringWork } from "./string-operations.js";
import { decodeEscapeChunk } from "safe-bash-byte-codec-engine/escapes";

interface TransformOptions {
  readonly doubleQuoted?: boolean;
  readonly maximumBytes: number;
  readonly byteLocale: boolean;
  readonly work: StringWork;
  readonly allocation: ValueAllocation;
}

function utf8Unit(bytes: Uint8Array, offset: number): { point: number; size: number } {
  const first = bytes[offset]!;
  if (first < 128) return { point: first, size: 1 };
  const size = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
  if (!size || offset + size > bytes.length) return { point: -1, size: 1 };
  let point = first & (127 >> size);
  for (let index = 1; index < size; index++) {
    const byte = bytes[offset + index]!;
    if (byte < 128 || byte > 191) return { point: -1, size: 1 };
    point = point * 64 + (byte & 63);
  }
  if (point < (size === 2 ? 128 : size === 3 ? 2048 : 65536) || point > 0x10ffff || point >= 0xd800 && point <= 0xdfff) return { point: -1, size: 1 };
  return { point, size };
}

const controlEscapes: Readonly<Record<number, number>> = { 7: 97, 8: 98, 9: 116, 10: 110, 11: 118, 12: 102, 13: 114, 27: 69 };

/** Two-pass transforms: output length is admitted before its buffer exists. */
export async function transformParameter(value: ShellValue, operator: "Q" | "E", options: TransformOptions): Promise<ShellValue> {
  const { work, allocation, maximumBytes } = options;
  work.signal.throwIfAborted();
  if (typeof value === "string") {
    if (value.length > maximumBytes) work.exhausted();
    if ((await scanString(value, work)).bytes > maximumBytes) work.exhausted();
  } else if (shellValueByteLength(value) > maximumBytes) work.exhausted();
  const input = shellValueBytes(value, allocation);
  let ansi = false;
  if (operator === "Q") {
    for (let offset = 0; offset < input.length;) {
      const pending = stringCheckpoint(work);
      if (pending) await pending;
      const unit = options.byteLocale ? { point: input[offset]!, size: 1 } : utf8Unit(input, offset);
      const printable = unit.point >= 32 && unit.point < 127 || !options.byteLocale && unit.point >= 128 && !/[\p{Cc}\p{Cf}\p{Cn}]/u.test(String.fromCodePoint(unit.point));
      if (!printable) ansi = true;
      offset += unit.size;
    }
  }
  let output: Uint8Array | undefined = undefined;
  let size = 0;
  const emit = (byte: number): void => {
    if (size >= maximumBytes) work.exhausted();
    if (output) output[size] = byte;
    size++;
  };
  const ascii = (text: string): void => { for (let index = 0; index < text.length; index++) emit(text.charCodeAt(index)); };
  const scan = async (): Promise<void> => {
    size = 0;
    if (operator === "Q") {
      const doubleQuoted = !ansi && options.doubleQuoted;
      ascii(ansi ? "$'" : doubleQuoted ? '"' : "'");
      for (let offset = 0; offset < input.length;) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        const unit = options.byteLocale ? { point: input[offset]!, size: 1 } : utf8Unit(input, offset);
        const printable = unit.point >= 32 && unit.point < 127 || !options.byteLocale && unit.point >= 128 && !/[\p{Cc}\p{Cf}\p{Cn}]/u.test(String.fromCodePoint(unit.point));
        if (ansi && !printable) {
          if (unit.size === 1 && controlEscapes[input[offset]!] !== undefined) { emit(92); emit(controlEscapes[input[offset]!]!); }
          else for (let index = 0; index < unit.size; index++) ascii("\\" + input[offset + index]!.toString(8).padStart(3, "0"));
        } else if (doubleQuoted && (unit.point === 34 || unit.point === 36 || unit.point === 92 || unit.point === 96)) { emit(92); emit(unit.point); }
        else if (!doubleQuoted && unit.point === 39) ascii(ansi ? "\\'" : "'\\''");
        else if (ansi && unit.point === 92) ascii("\\\\");
        else for (let index = 0; index < unit.size; index++) emit(input[offset + index]!);
        offset += unit.size;
      }
      emit(doubleQuoted ? 34 : 39);
      return;
    }
    for (let offset = 0; offset < input.length;) {
      const decoded = decodeEscapeChunk(input.subarray(offset), { unicode: !options.byteLocale, shell: "parameter" });
      const pending = stringCheckpoint(work, decoded.read);
      if (pending) await pending;
      for (const byte of decoded.bytes) emit(byte);
      offset += decoded.read;
      if (decoded.stop) return;
    }
  };
  await scan();
  allocation.reserve(size + 64, 1);
  output = new Uint8Array(size);
  await scan();
  work.signal.throwIfAborted();
  return shellValueFromBytes(output, allocation);
}
