import { FsError } from "safe-bash-contracts";
import { bytesFrom, utf8ByteLength } from "safe-bash-byte-engine";
import type { ColumnBudget } from "./internal.js";

export interface Cell { readonly text: string; readonly width: number }

export function whitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\r" || character === "\v" || character === "\f";
}

export function widthOf(point: number): number {
  if ((point >= 0x0300 && point <= 0x036f) || (point >= 0x1ab0 && point <= 0x1aff)
    || (point >= 0x1dc0 && point <= 0x1dff) || (point >= 0x20d0 && point <= 0x20ff)
    || (point >= 0xfe00 && point <= 0xfe0f) || (point >= 0xfe20 && point <= 0xfe2f)
    || (point >= 0xe0100 && point <= 0xe01ef)
    || (point >= 0x200b && point <= 0x200f) || (point >= 0x2060 && point <= 0x206f)
    || point === 0xfeff) return 0;
  if ((point >= 0x1100 && point <= 0x115f) || point === 0x2329 || point === 0x232a
    || (point >= 0x2e80 && point <= 0xa4cf) || (point >= 0xac00 && point <= 0xd7a3)
    || (point >= 0xf900 && point <= 0xfaff) || (point >= 0xfe10 && point <= 0xfe19)
    || (point >= 0xfe30 && point <= 0xfe6f) || (point >= 0xff01 && point <= 0xff60)
    || (point >= 0xffe0 && point <= 0xffe6) || (point >= 0x1f300 && point <= 0x1faff)
    || (point >= 0x20000 && point <= 0x3fffd)) return 2;
  return 1;
}

function nonprinting(point: number): boolean {
  return point < 0x20 || (point >= 0x7f && point <= 0x9f) || (point >= 0x2028 && point <= 0x202e);
}

export function validateScalar(character: string, allowTab = false): void {
  const point = character.codePointAt(0)!;
  if ((nonprinting(point) && !(allowTab && point === 9)) || (point >= 0xd800 && point <= 0xdfff)) {
    throw new FsError("EINVAL", { message: `unsupported control or non-scalar U+${point.toString(16).toUpperCase().padStart(4, "0")}` });
  }
}

export function cell(text: string, budget: ColumnBudget): Cell | Promise<Cell> {
  let fastAscii = true;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c >= 0x7f) { fastAscii = false; break; }
  }
  if (fastAscii) {
    if (text.length > 0) {
      const w = budget.work(text.length);
      if (w) {
        return w.then(() => {
          budget.check(text.length, budget.columnLimits.maxWidth, "display width");
          return { text, width: text.length };
        });
      }
      budget.check(text.length, budget.columnLimits.maxWidth, "display width");
    }
    return { text, width: text.length };
  }
  return cellSlow(text, budget);
}

async function cellSlow(text: string, budget: ColumnBudget): Promise<Cell> {
  let width = 0, start = 0, offset = 0;
  const parts: string[] = [];
  for (const character of text) {
    { const s = budget.step(); if (s) await s; }
    const point = character.codePointAt(0)!;
    const escaped = character !== "\t" && nonprinting(point);
    if (!escaped) validateScalar(character, true);
    const size = escaped ? utf8ByteLength(character) * 4 : character === "\t" ? 8 - width % 8 : widthOf(point);
    budget.check(size, budget.columnLimits.maxWidth - width, "display width");
    width += size;
    if (escaped || character === "\t") {
      parts.push(text.slice(start, offset));
      if (escaped) {
        for (const byte of bytesFrom(character)) parts.push(`\\x${byte.toString(16).padStart(2, "0")}`);
      } else parts.push(" ".repeat(size));
      start = offset + character.length;
    }
    offset += character.length;
  }
  return { text: parts.length ? [...parts, text.slice(start)].join("") : text, width };
}

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decode(bytes: Uint8Array): string {
  try { return utf8FatalDecoder.decode(bytes); }
  catch { /* Preserve valid UTF-8 runs and escape each malformed byte below. */ }
  let text = "", start = 0;
  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset]!;
    let size = first < 0x80 ? 1 : first >= 0xc2 && first <= 0xdf ? 2
      : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
    if (offset + size > bytes.length) size = 0;
    for (let index = 1; index < size; index++) {
      const next = bytes[offset + index]!;
      if (next < 0x80 || next > 0xbf
        || (index === 1 && ((first === 0xe0 && next < 0xa0)
          || (first === 0xed && next > 0x9f)
          || (first === 0xf0 && next < 0x90)
          || (first === 0xf4 && next > 0x8f)))) size = 0;
    }
    if (size) offset += size;
    else {
      text += utf8FatalDecoder.decode(bytes.subarray(start, offset));
      text += `\\x${first.toString(16).padStart(2, "0")}`;
      start = ++offset;
    }
  }
  return text + utf8FatalDecoder.decode(bytes.subarray(start));
}

export async function fields(text: string, separator: Set<string> | undefined, budget: ColumnBudget, remainingCells: number, columnLimit = 0, outputSeparatorBytes?: number): Promise<string[]> {
  const result: string[] = [];
  let start = 0, offset = 0, work = 0;
  const append = (end: number): void => {
    if (outputSeparatorBytes !== undefined) budget.project(result.length ? outputSeparatorBytes : 1);
    budget.check(result.length + 1, budget.columnLimits.maxFields, "fields per row");
    budget.check(result.length + 1, remainingCells, "cells");
    budget.retain(end - start);
    result.push(text.slice(start, end));
  };
  for (const character of text) {
    const delimiter = separator ? separator.has(character) : character === " " || character === "\t";
    const remainder = columnLimit && result.length + 1 === columnLimit && (separator || !delimiter);
    // Charge scalar runs before retaining a field or returning the remainder.
    // Bound runs so long fields still check execution and yield to cancellation.
    if (++work === 256 || delimiter || remainder) {
      const pending = budget.work(work);
      if (pending) await pending;
      work = 0;
    }
    if (remainder) {
      start = offset;
      append(text.length);
      return result;
    }
    if (delimiter) {
      if (separator || offset > start) append(offset);
      start = offset + character.length;
    }
    offset += character.length;
  }
  if (work) { const pending = budget.work(work); if (pending) await pending; }
  if (separator || offset > start) append(offset);
  return result;
}
