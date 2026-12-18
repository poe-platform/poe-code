import htmlEntities from "./html-entities.json" with { type: "json" };
import type { Resources } from "./resources.js";

// HTML 4 entities used by ExifTool 13.59 HTML.pm (including XML's apos).
const htmlNames = new Map(Object.entries(htmlEntities).map(([name, code]) => [code, name]));
const xmlEntities: Readonly<Record<string, number>> = { quot: 34, amp: 38, apos: 39, lt: 60, gt: 62 };
const markupEscapes: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" };
const cEscapes: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\\": "\\\\" };
const cUnescapes: Readonly<Record<string, string>> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", "0": "\0", "\\": "\\" };

export function escapeValue(value: string, kind: "html" | "xml" | "c", resources: Resources): string {
  // Reserve scans and maximum expansion before allocating encoded fragments.
  // HTML 4 names and numeric references fit within ten ASCII characters.
  const extent = value.length * (kind === "html" ? 10 : kind === "xml" ? 6 : 4);
  resources.admit("work", value.length * 8 + extent);
  resources.admit("decoded", extent * 2);
  resources.admit("retained", extent * 8);
  resources.admit("output", extent * 3);
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (kind === "c") result += cEscapes[character] ?? (code < 32 || code === 127 ? "\\x" + code.toString(16).padStart(2, "0") : character);
    else if (markupEscapes[character]) result += markupEscapes[character];
    else if (kind === "html" && code > 127) result += "&" + (htmlNames.get(code) ?? "#x" + code.toString(16)) + ";";
    else result += character;
  }
  resources.signal.throwIfAborted();
  return result;
}

export function unescapeValue(value: string, kind: "html" | "xml" | "c", resources: Resources): string {
  resources.admit("work", value.length * 16);
  resources.admit("decoded", value.length * 2);
  resources.admit("retained", value.length * 16);
  const entities: Readonly<Record<string, number>> = kind === "html" ? htmlEntities : xmlEntities;
  let result = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (kind === "c" && character === "\\" && index + 1 < value.length) {
      const next = value[++index]!;
      const hex = value.slice(index + 1, index + 3);
      if (next === "x" && hex.length === 2 && [...hex].every(c => "0123456789abcdefABCDEF".includes(c))) {
        result += String.fromCharCode(parseInt(hex, 16)); index += 2;
      } else result += cUnescapes[next] ?? next;
    } else if (kind !== "c" && character === "&") {
      let end = index + 1;
      // Stop at the first non-entity character, so malformed ampersands cannot
      // make scans quadratic. Numeric references need no temporary substrings.
      let code = 0, digits = 0;
      const numeric = value[end] === "#";
      if (numeric) end++;
      const hex = numeric && value[end] === "x";
      if (hex) end++;
      const start = end;
      while (end < value.length) {
        const c = value[end]!;
        if (numeric) {
          const digit = "0123456789abcdef".indexOf(c.toLowerCase());
          if (digit < 0 || digit >= (hex ? 16 : 10)) break;
          code = Math.min(0x110000, code * (hex ? 16 : 10) + digit); digits++;
        } else if (!((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9"))) break;
        end++;
      }
      const name = numeric ? "" : value.slice(start, end);
      const decoded = numeric ? (digits ? code : undefined) : Object.hasOwn(entities, name) ? entities[name] : undefined;
      if (value[end] === ";" && decoded !== undefined && decoded <= 0x10ffff) {
        result += String.fromCodePoint(decoded); index = end;
      } else { result += value.slice(index, end); index = end - 1; }
    } else result += character;
  }
  resources.signal.throwIfAborted();
  return result;
}
