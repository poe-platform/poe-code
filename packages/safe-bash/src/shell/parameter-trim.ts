import { shellValueByteLength } from "../contracts/value.js";
import { shellValueBytes, shellValueFromBytes, type ShellValue, type ValueAllocation } from "../contracts/value.js";
import { compilePattern, compilePatternBoundaries } from "./pattern.js";
import { nextCodePointOffset, previousCodePointOffset, sliceScalarString, stringCheckpoint, type StringWork } from "./string-operations.js";
import { convertCaseCharacter, convertCaseChunk } from "safe-bash-byte-codec-engine/case";

interface Projection {
  bytes: string;
  text: string;
  offsets: Int32Array;
  invalid: Uint32Array;
}

export function isWellFormedString(text: string, byteMode: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (byteMode) {
      if (code >= 128) return false;
    } else if (code >= 0xd800 && code <= 0xdfff) {
      if (code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++;
          continue;
        }
      }
      return false;
    }
  }
  return true;
}

function reserveScopeBytes(allocation: ValueAllocation | undefined, bytes: number, slots: number): void {
  if (!allocation) return;
  const scoped = allocation as ValueAllocation & { reserveBytes?: (b: number) => void };
  if (scoped.reserveBytes) scoped.reserveBytes(bytes);
  else allocation.reserve(bytes, slots);
}

export async function projectParameterBytes(bytes: Uint8Array, work: StringWork): Promise<Projection> {
  work.allocation?.reserve(128 + (bytes.length + 1) * 16, 0);
  const offsets = new Int32Array(bytes.length + 1).fill(-1);
  const invalid = new Uint32Array(bytes.length + 1);
  let text = "";
  let binary = "";
  let errors = 0;
  for (let position = 0; position < bytes.length;) {
    const pending = stringCheckpoint(work);
    if (pending) await pending;
    offsets[position] = text.length;
    const first = bytes[position]!;
    let width = first < 128 ? 1 : first >= 194 && first <= 223 ? 2 : first >= 224 && first <= 239 ? 3 : first >= 240 && first <= 244 ? 4 : 0;
    let point = width === 1 ? first : first & (127 >> width);
    if (position + width > bytes.length) width = 0;
    for (let index = 1; index < width; index++) {
      const next = bytes[position + index]!;
      if (next < 128 || next > 191) { width = 0; break; }
      point = point * 64 + (next & 63);
    }
    if (width > 1 && (point < (width === 2 ? 128 : width === 3 ? 2048 : 65536) || point > 1114111 || point >= 55296 && point <= 57343)) width = 0;
    if (!width) { width = 1; point = 56320 + first; errors++; }
    text += String.fromCodePoint(point);
    for (let index = 0; index < width; index++) {
      binary += String.fromCharCode(bytes[position + index]!);
      invalid[position + index + 1] = errors;
    }
    position += width;
  }
  offsets[bytes.length] = text.length;
  return { bytes: binary, text, offsets, invalid };
}

export async function prepareParameterTrim(parts: readonly { value: ShellValue; literal: boolean }[], operator: string, byteMode: boolean, work: StringWork, allocation?: ValueAllocation, maximumBytes = Number.MAX_SAFE_INTEGER, extglob = false): Promise<(value: ShellValue) => Promise<ShellValue>> {
  const part = parts.length === 1 ? parts[0] : undefined;
  let suffixMatch: Awaited<ReturnType<typeof compilePattern>> | undefined;
  if ((operator === "%" || operator === "%%") && part && !part.literal && typeof part.value === "string" && isWellFormedString(part.value, byteMode)) {
    const pattern = part.value;
    const memberStart = pattern[1] === "!" || pattern[1] === "^" ? 2 : 1;
    // A single bracket class may start with a literal ']'. Nested classes and
    // escapes keep the general path; membership still uses the pattern compiler.
    const singleClass = pattern[0] === "[" && pattern.length > memberStart + 1
      && pattern.indexOf("]", pattern[memberStart] === "]" ? memberStart + 1 : memberStart) === pattern.length - 1
      && !pattern.includes("[", 1) && !pattern.includes("\\");
    if (pattern === "?" || singleClass) suffixMatch = await compilePattern(pattern, work, false, extglob, false, false, !byteMode);
  }
  let fastOk = operator === "#" || operator === "##" || operator === "%" || operator === "%%";
  let prefixStar = false;
  let suffixStar = false;
  let seenLiteral = false;
  let literal = "";
  for (let p = 0; fastOk && p < parts.length; p++) {
    const part = parts[p]!;
    if (typeof part.value !== "string") { fastOk = false; break; }
    const pending = stringCheckpoint(work, part.value.length + 1);
    if (pending) await pending;
    if (!isWellFormedString(part.value, byteMode)) {
      fastOk = false;
      break;
    }
    const text = part.value;
    reserveScopeBytes(work.allocation, 64 + text.length * 4, 0);
    if (part.literal) {
      if (text.length > 0) {
        if (suffixStar) { fastOk = false; break; }
        literal += text;
        seenLiteral = true;
      }
    } else {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === "\\" || ch === "?" || ch === "[" || (extglob && "()|+!@".includes(ch))) { fastOk = false; break; }
        if (ch === "*") {
          if (extglob && text[i + 1] === "(") { fastOk = false; break; }
          if (!seenLiteral) prefixStar = true;
          else suffixStar = true;
        } else {
          if (suffixStar) { fastOk = false; break; }
          literal += ch;
          seenLiteral = true;
        }
      }
      if (!fastOk) break;
    }
  }
  return async value => {
    if (suffixMatch && typeof value === "string" && isWellFormedString(value, byteMode)) {
      const pending = stringCheckpoint(work, value.length + 1);
      if (pending) await pending;
      if (value.length === 0) return value;
      const start = previousCodePointOffset(value, value.length);
      const matched = suffixMatch(value, start);
      if (!(typeof matched === "boolean" ? matched : await matched)) return value;
      work.signal.throwIfAborted();
      reserveScopeBytes(allocation, start * 3 + 64, 1);
      return sliceScalarString(value, 0, start);
    }
    if (fastOk && !(prefixStar && suffixStar) && typeof value === "string" && isWellFormedString(value, byteMode)) {
      const pending = stringCheckpoint(work, value.length + literal.length + 1);
      if (pending) await pending;
      reserveScopeBytes(work.allocation, 128 + value.length * 4, 0);
      let result: string | undefined;
      if (!prefixStar && !suffixStar) {
        if (operator === "#" || operator === "##") {
          if (value.startsWith(literal)) result = sliceScalarString(value, literal.length);
        } else {
          if (value.endsWith(literal)) result = sliceScalarString(value, 0, value.length - literal.length);
        }
      } else if (prefixStar) {
        if (literal.length === 0) {
          result = operator.length === 2 ? "" : value;
        } else if (operator === "#") {
          const idx = value.indexOf(literal);
          if (idx >= 0) result = sliceScalarString(value, idx + literal.length);
        } else if (operator === "##") {
          const idx = value.lastIndexOf(literal);
          if (idx >= 0) result = sliceScalarString(value, idx + literal.length);
        } else if (operator === "%") {
          if (value.endsWith(literal)) result = sliceScalarString(value, 0, value.length - literal.length);
        } else {
          if (value.endsWith(literal)) result = "";
        }
      } else {
        if (operator === "#") {
          if (value.startsWith(literal)) result = sliceScalarString(value, literal.length);
        } else if (operator === "##") {
          if (value.startsWith(literal)) result = "";
        } else if (operator === "%") {
          const idx = value.lastIndexOf(literal);
          if (idx >= 0) result = sliceScalarString(value, 0, idx);
        } else {
          const idx = value.indexOf(literal);
          if (idx >= 0) result = sliceScalarString(value, 0, idx);
        }
      }
      work.signal.throwIfAborted();
      if (result === undefined) return value;
      reserveScopeBytes(allocation, result.length * 3 + 64, 1);
      return result;
    }
    return trimParameter(value, parts, operator, byteMode, work, allocation, maximumBytes, extglob);
  };
}

export async function trimParameter(value: ShellValue, parts: readonly { value: ShellValue; literal: boolean }[], operator: string, byteMode: boolean, work: StringWork, allocation?: ValueAllocation, maximumBytes = Number.MAX_SAFE_INTEGER, extglob = false): Promise<ShellValue> {
  const bytes = shellValueBytes(value, work.allocation);
  let bytePattern = "";
  for (const part of parts) {
    const fragment = shellValueBytes(part.value, work.allocation);
    work.allocation?.reserve(64 + fragment.length * 4, 0);
    for (const byte of fragment) {
      const pending = stringCheckpoint(work);
      if (pending) await pending;
      const character = String.fromCharCode(byte);
      if (part.literal && (extglob ? "\\*?[]-^()|+!@:" : "\\*?[]-^!:").includes(character)) bytePattern += "\\";
      bytePattern += character;
    }
  }
  work.allocation?.reserve(64 + bytePattern.length, 0);
  const patternBytes = new Uint8Array(bytePattern.length);
  for (let position = 0; position < patternBytes.length; position++) {
    const pending = stringCheckpoint(work);
    if (pending) await pending;
    patternBytes[position] = bytePattern.charCodeAt(position);
  }
  const projectedPattern = await projectParameterBytes(patternBytes, work);
  const unicodePattern = projectedPattern.text;
  const patternInvalid = projectedPattern.invalid.at(-1)! > 0;
  if (["^", "^^", ",", ",,"].includes(operator)) {
    const pattern = (byteMode ? bytePattern : unicodePattern) || (parts.some(part => part.literal) ? "" : "?");
    // The default and unquoted '?' select every unit without a subject projection.
    const match = pattern === "?" ? undefined : await compilePattern(pattern, work, false, extglob, false, false, !byteMode);
    // Four bytes contain the first UTF-8 unit; single-character operators never inspect the tail.
    const subject = match ? await projectParameterBytes(operator.length === 1 ? bytes.subarray(0, 4) : bytes, work) : undefined;
    let output: Uint8Array | undefined = undefined;
    let size = 0;
    const encoder = new TextEncoder();
    const scan = async (): Promise<void> => {
      size = 0;
      for (let start = 0; start < bytes.length;) {
        if (operator.length === 1 && start > 0) {
          const length = bytes.length - start;
          const pending = stringCheckpoint(work, length);
          if (pending) await pending;
          if (size + length > maximumBytes) work.exhausted();
          output?.set(bytes.subarray(start), size);
          size += length;
          break;
        }
        if (!match) {
          const chunk = convertCaseChunk(bytes.subarray(start), operator.startsWith("^"), !byteMode, operator.length === 1);
          const pending = stringCheckpoint(work, chunk.read);
          if (pending) await pending;
          if (size + chunk.bytes.length > maximumBytes) work.exhausted();
          output?.set(chunk.bytes, size);
          size += chunk.bytes.length;
          start += chunk.read;
          continue;
        }
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        let end = start + 1;
        if (!byteMode) while (subject!.offsets[end] === -1) end++;
        const character = byteMode ? subject!.bytes[start]! : subject!.text.slice(subject!.offsets[start]!, subject!.offsets[end]!);
        let converted = character;
        if ((operator.length === 2 || start === 0) && subject!.invalid[start] === subject!.invalid[end]) {
          const matched = match(character);
          if (typeof matched === "boolean" ? matched : await matched) {
            converted = convertCaseCharacter(character, operator.startsWith("^"), !byteMode);
          }
        }
        const length = converted === character ? end - start : shellValueByteLength(converted);
        if (size + length > maximumBytes) work.exhausted();
        if (output) {
          if (converted === character) output.set(bytes.subarray(start, end), size);
          else encoder.encodeInto(converted, output.subarray(size, size + length));
        }
        size += length;
        start = end;
      }
    };
    await scan();
    work.allocation?.reserve(size + 64, 1);
    output = new Uint8Array(size);
    await scan();
    work.signal.throwIfAborted();
    return shellValueFromBytes(output, allocation);
  }
  const subject = await projectParameterBytes(bytes, work);
  const prefix = operator.startsWith("#");
  const longest = operator.length === 2;
  let cut: number | undefined;
  if (byteMode || !subject.invalid.at(-1)) {
    const text = byteMode ? subject.bytes : subject.text;
    const boundaries = await compilePatternBoundaries(byteMode ? bytePattern : unicodePattern, work, false, extglob, !byteMode);
    const ends = await boundaries(text, !longest && prefix, !prefix);
    let boundary = longest === prefix ? text.length : 0;
    while (true) {
      const pending = stringCheckpoint(work);
      if (pending) await pending;
      if (ends[prefix ? 0 : boundary] === (prefix ? boundary : text.length)) {
        if (byteMode) cut = boundary;
        else for (let position = 0; position < subject.offsets.length; position++) {
          const scanning = stringCheckpoint(work);
          if (scanning) await scanning;
          if (subject.offsets[position] === boundary) { cut = position; break; }
        }
        break;
      }
      if (boundary === (longest === prefix ? 0 : text.length)) break;
      boundary = longest === prefix ? previousCodePointOffset(text, boundary) : nextCodePointOffset(text, boundary);
    }
  } else {
    const validSpan = (start: number, end: number): boolean => !patternInvalid
      && subject.offsets[start]! >= 0 && subject.offsets[end]! >= 0
      && subject.invalid[start] === subject.invalid[end];
    const byteBoundaries = await compilePatternBoundaries(bytePattern, work, false, extglob);
    // A valid UTF-8 prefix must not hide a later eligible byte match.
    const byteEnds = await byteBoundaries(subject.bytes, !longest && prefix, !prefix,
      prefix ? end => !validSpan(0, end) : undefined);
    let unicodeEnds: Float64Array | undefined;
    if (!patternInvalid) {
      let validPrefix = 0;
      if (prefix) while (subject.invalid[validPrefix + 1] === 0) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        validPrefix++;
      }
      const unicodeBoundaries = await compilePatternBoundaries(unicodePattern, work, false, extglob, true);
      unicodeEnds = await unicodeBoundaries(subject.text, !longest && prefix, !prefix,
        prefix ? end => end <= subject.offsets[validPrefix]! : undefined);
    }
    for (let length = longest ? bytes.length : 0; longest ? length >= 0 : length <= bytes.length; length += longest ? -1 : 1) {
      const pending = stringCheckpoint(work);
      if (pending) await pending;
      const start = prefix ? 0 : bytes.length - length;
      const end = prefix ? length : bytes.length;
      const matched = validSpan(start, end)
        ? unicodeEnds![subject.offsets[start]!] === subject.offsets[end]
        : byteEnds[start] === end;
      if (matched) { cut = prefix ? end : start; break; }
    }
  }
  work.signal.throwIfAborted();
  if (cut === undefined) return value;
  return shellValueFromBytes(bytes.subarray(prefix ? cut : 0, prefix ? bytes.length : cut), allocation);
}
