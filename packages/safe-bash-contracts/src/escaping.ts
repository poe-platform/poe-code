import { writeBytes, type ByteSink } from "./index.js";
import { yieldTurn } from "./yield.js";
import { shellValueByteLength } from "./value.js";

const controls: Readonly<Record<number, string>> = { 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 92: "\\\\" };
const encoder = new TextEncoder();

function* parts(value: string, mode: "display" | "diagnostic"): Generator<string> {
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (mode === "diagnostic" && (point === 9 || point === 10 || point >= 32 && (point < 127 || point > 159))) {
      yield character;
    } else if (point < 128) {
      yield controls[point] ?? (point >= 32 && point < 127 ? character : `\\${point.toString(8).padStart(3, "0")}`);
    } else {
      for (const byte of encoder.encode(character)) {
        yield controls[byte] ?? (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : `\\${byte.toString(8).padStart(3, "0")}`);
      }
    }
  }
}

export function escapeText(value: string, mode: "display" | "diagnostic", checkOutput?: (bytes: number) => void): string {
  let clean = true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code >= 127 || code === 92) {
      clean = false;
      break;
    }
  }
  if (clean) {
    checkOutput?.(value.length);
    return value;
  }
  let result = "", bytes = 0;
  const batch: string[] = [];
  for (const part of parts(value, mode)) {
    bytes += shellValueByteLength(part);
    checkOutput?.(bytes);
    batch.push(part);
    if (batch.length === 1024) {
      result += batch.join("");
      batch.length = 0;
    }
  }
  return result + batch.join("");
}

/** GNU shell-escape-always operand quoting; C locale unless UTF-8 is enabled. */
export function quoteShellOperand(value: string, utf8 = false): string {
  const nonprintable = utf8 ? /[\p{Cc}\p{Cn}\p{Zl}\p{Zp}]/u : /[^\x20-\x7e]/;
  const printable = !nonprintable.test(value);
  if (printable && !value.includes("'")) return `'${value}'`;
  if (printable && !["$", "`", "\\", '"'].some(character => value.includes(character))) return `"${value}"`;
  const escapes: Readonly<Record<number, string>> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
  let result = "'", escaped = false;
  const batch: string[] = [];
  for (const character of value) {
    const point = character.codePointAt(0)!;
    const special = nonprintable.test(character);
    if (special !== escaped) {
      batch.push(special ? "'$'" : point === 39 ? "" : "''");
      escaped = special;
    }
    if (special) {
      for (const byte of encoder.encode(character)) batch.push(escapes[byte] ?? `\\${byte.toString(8).padStart(3, "0")}`);
    } else batch.push(point === 39 ? "'\\''" : character);
    if (batch.length >= 1024) {
      result += batch.join("");
      batch.length = 0;
    }
  }
  return `${result}${batch.join("")}'`;
}

export async function writeDiagnostic(sink: ByteSink, value: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  let chunk = "", bytes = 0, work = 0;
  for (const part of parts(value, "diagnostic")) {
    signal?.throwIfAborted();
    const size = shellValueByteLength(part);
    if (bytes + size > 16_384) {
      await writeBytes(sink, encoder.encode(chunk), signal);
      chunk = ""; bytes = 0;
    }
    chunk += part; bytes += size;
    if (++work % 1024 === 0) await yieldTurn(signal);
  }
  if (bytes) await writeBytes(sink, encoder.encode(chunk), signal);
  signal?.throwIfAborted();
}
