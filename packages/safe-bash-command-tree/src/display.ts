import { nameParts } from "./names.js";
import type { Arguments } from "./arguments.js";
import { escapedName, type WalkBudget } from "./io.js";
import type { FuseStat } from "safe-bash-contracts";

export function markup(value: string, budget: WalkBudget, ascii = false, attribute = false): string {
  budget.outputText(value);
  let result = "";
  for (const character of value) {
    budget.step();
    const point = character.codePointAt(0)!;
    if ((point < 32 && ![9, 10, 13].includes(point)) || point === 0xfffe || point === 0xffff) result += ascii ? "&#65533;" : "�";
    // Literal attribute whitespace is normalized to spaces by XML readers.
    else if (attribute && (point === 9 || point === 10 || point === 13)) result += `&#${point};`;
    else if (ascii && point >= 127) result += `&#${point};`;
    else result += character === "&" ? "&amp;" : character === "<" ? "&lt;" : character === ">" ? "&gt;" : character === '"' ? "&quot;" : character;
    budget.checkOutput(result.length);
  }
  budget.outputText(result);
  return result;
}

export function filename(value: Uint8Array, args: Arguments, budget: WalkBudget): string | Uint8Array {
  let text = "";
  if (args.names === "literal") {
    budget.outputText(value);
    if (!args.quote) return value;
    const quoted = new Uint8Array(value.length + 2);
    quoted[0] = quoted[quoted.length - 1] = 34;
    quoted.set(value, 1);
    budget.outputText(quoted);
    return quoted;
  }
  else if (args.names === "question") {
    const utf8 = budget.filenameCharset() === "UTF-8";
    for (const part of utf8 ? nameParts(value) : value) {
      budget.step();
      const character = typeof part === "number" && part < 128 ? String.fromCharCode(part) : part;
      if (typeof character === "number") { text += "?"; budget.checkOutput(text.length); continue; }
      const point = character.codePointAt(0)!;
      text += (point < 32 && (utf8 || !"\b\t\n\f\r".includes(character))) || (point >= 127 &&
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(character)) ? "?" : escapedName(character, budget);
      budget.checkOutput(text.length);
    }
  } else text = escapedName(value, budget);
  if (args.quote) text = `"${text.replaceAll('"', '\\"')}"`;
  budget.outputText(text);
  return text;
}

export function indicator(type: FuseStat["type"] | undefined, mode = 0): string {
  return type === "directory" ? "/" : type === "socket" ? "=" : type === "fifo" ? "|" : type === "file" && (mode & 0o111) ? "*" : "";
}

export function colors(budget: WalkBudget): Map<string, string> {
  const result = new Map([["di", "01;34"], ["ln", "01;36"], ["ex", "01;32"], ["fi", "00"], ["pi", "33"], ["so", "01;35"]]);
  const value = budget.context.env.TREE_COLORS ?? budget.context.env.LS_COLORS;
  if (value !== undefined) {
    budget.text(value);
    budget.step(value.length);
    for (const field of value.split(":")) {
      const equal = field.indexOf("=");
      if (equal < 0) continue;
      const code = field.slice(equal + 1);
      if ([...code].every(character => character === ";" || (character >= "0" && character <= "9"))) result.set(field.slice(0, equal), code);
    }
  }
  return result;
}

export function colorCode(type: FuseStat["type"] | undefined, mode: number, name: string, palette: Map<string, string>): string {
  const key = type === "directory" ? "di" : type === "symlink" ? "ln" : type === "fifo" ? "pi" : type === "socket" ? "so" : mode & 0o111 ? "ex" : "fi";
  let code = palette.get(key) ?? "00";
  if (key === "fi") for (const [pattern, value] of palette) if (pattern.startsWith("*") && name.endsWith(pattern.slice(1))) code = value;
  return code;
}

export function urlPath(value: Uint8Array): string {
  let result = "";
  for (const byte of value) {
    const character = String.fromCharCode(byte);
    result += byte < 128 && (character === "/" || encodeURIComponent(character) === character)
      ? character : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return result;
}

/** Structured formats require Unicode; keep undecodable bytes visible as octal. */
export function nameText(value: Uint8Array, budget: WalkBudget): string {
  let result = "";
  for (const part of nameParts(value)) {
    budget.step();
    result += typeof part === "number" ? `\\${part.toString(8).padStart(3, "0")}` : part;
    budget.checkOutput(result.length);
  }
  budget.outputText(result);
  return result;
}
