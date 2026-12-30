import { BytePath } from "@poe-code/safe-fs/contracts";
import { portableWidth } from "safe-bash-command-fold";
import type { DiffColors } from "./diff-palette.js";
import type { Edit } from "./diff-format.js";
import { ToolError,type Budget } from "safe-bash-diff-engine/shared";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";

export interface DisplayOptions {
  color?: boolean;
  colors?: DiffColors;
  width: number;
  tabsize?: number;
  cLocale?: boolean;
  suppressBlankEmpty?: boolean;
  expand: boolean;
  initialTab: boolean;
  leftColumn: boolean;
  suppressCommon: boolean;
  symbol: string;
}

export function colorCode(code: keyof DiffColors, options?: DisplayOptions): string {
  return options?.color ? options.colors?.[code] ?? `\u001b[${code}m` : "";
}

export function colorText(text: string, code: 1 | 31 | 32 | 36, options?: DisplayOptions): string {
  if (!options?.color) return text;
  const newline = text.endsWith("\n");
  return `${colorCode(code, options)}${newline ? text.slice(0, -1) : text}${colorCode(0, options)}${newline ? "\n" : ""}`;
}

/** GNU C-locale filename quoting, also used for labels in directory sections. */
export function quoteDiffName(name: string | BytePath): string {
  const bytes = typeof name === "string" ? encodeBytes(name) : name.bytes();
  const needsQuotes = !bytes.length || bytes.some(byte => byte <= 32 || byte > 127 || byte === 34 || byte === 92);
  if (!needsQuotes) return new TextDecoder().decode(bytes);
  const escapes: Readonly<Record<number, string>> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 34: '\\"', 92: "\\\\" };
  let quoted = '"';
  for (const byte of bytes) {
    quoted += escapes[byte] ?? (byte >= 32 && byte <= 127 ? String.fromCharCode(byte) : `\\${byte.toString(8).padStart(3, "0")}`);
  }
  return quoted + '"';
}

/** GNU shell-style quoting for the original option arguments in a header. */
export function quoteDiffArgument(argument: string): string {
  let needsQuotes = !argument || argument === "{" || argument === "}"
    || argument.startsWith("#") || argument.startsWith("~");
  let doubleQuotes = argument.includes("'");
  for (const character of argument) {
    needsQuotes ||= " \t\n\r!\"$&'()*;<=>?[\\^`|".includes(character);
    doubleQuotes &&= " %'+,-./0123456789:@ABCDEFGHIJKLMNOPQRSTUVWXYZ]_abcdefghijklmnopqrstuvwxyz".includes(character);
  }
  if (!needsQuotes) return argument;
  if (doubleQuotes) return `"${argument}"`;
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

export function displayWidth(character: string, cLocale: boolean): number {
  if (character < " " || (character >= "\u007f" && (cLocale || character < "\u00a0"))) return 0;
  return character < "\u007f" || character === "\u00ad" ? 1 : portableWidth(character.codePointAt(0)!);
}

export function expandTabs(line: string, prefix = "", tabsize = 8, maxLength = Infinity, cLocale = false, comparison = false): string {
  let column = 0;
  let result = "";
  let afterCr = false;
  for (const character of line) {
    if (afterCr && character !== "\n") result += prefix;
    afterCr = character === "\r";
    if (character === "\t") {
      const count = tabsize - column % tabsize;
      if (result.length + count > maxLength) throw new ToolError("output byte limit exceeded");
      result += " ".repeat(count);
      column += count;
    } else {
      result += character;
      if (character === "\r") column = 0;
      else if (character === "\b") column = Math.max(0, column - 1);
      else if (!comparison) column += displayWidth(character, cLocale);
      // -E comparison has different control-byte rules from output display.
      else if (character !== "\0" && character !== "\u0007" && character !== "\f" && character !== "\v") column += (cLocale && character >= "\u0080" ? 0 : character < "\u00a0" || character === "\u00ad" ? 1 : portableWidth(character.codePointAt(0)!));
    }
  }
  return result;
}

function clipped(line: string, width: number, expand: boolean, tabsize: number, cLocale: boolean, indent = ""): { text: string; column: number } {
  let column = 0, inputColumn = 0, text = "";
  for (const character of line) {
    if (character === "\n") break;
    if (character === "\r") {
      text += character + indent;
      column = 0;
      inputColumn = 0;
      continue;
    }
    const cells = displayWidth(character, cLocale);
    // Retain the input cursor beyond the edge so backspaces can return into view.
    let next = character === "\b" ? Math.max(0, inputColumn - 1) : character === "\t" ? inputColumn + tabsize - inputColumn % tabsize : inputColumn + cells;
    inputColumn = next;
    if (character === "\t") {
      if (!expand && next >= width) continue;
      if (expand) next = Math.min(next, width);
    }
    if (next > width) continue;
    if (character === "\b" && next >= column) {
      // A clipped tab left the output cursor behind the returning input cursor.
      if (next >= width) continue;
      text += " ".repeat(next - column);
    } else text += character === "\t" && expand ? " ".repeat(next - column) : character;
    column = next;
  }
  return { text, column };
}

function padding(column: number, target: number, expand: boolean, tabsize: number): string {
  let result = "";
  if (!expand) while (column + tabsize - column % tabsize <= target) {
    result += "\t";
    column += tabsize - column % tabsize;
  }
  return result + " ".repeat(Math.max(0, target - column));
}

export async function sideBySide(changes: readonly Edit[], options: DisplayOptions, budget: Budget, append: (text: string) => void | Promise<void>): Promise<void> {
  const env = budget.context.env;
  const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
  const cLocale = ctype === "C" || ctype === "POSIX";
  // GNU aligns the right column to a tab stop unless -t is used.
  const tabsize = options.tabsize ?? 8;
  let half = Math.max(0, Math.floor((options.width - 3) / 2));
  let rightStart = options.width - half;
  if (!options.expand) {
    rightStart = Math.floor((options.width + tabsize + 3) / (2 * tabsize)) * tabsize;
    half = Math.max(0, Math.min(rightStart - 3, options.width - rightStart));
    if (half === 0) rightStart = options.width;
  }
  const markerColumn = Math.max(0, Math.floor((half + rightStart - 1) / 2));
  const row = async (left: string | undefined, right: string | undefined, marker: string) => {
    if (marker === " " && options.suppressCommon) return;
    if (options.width > budget.limits.maxOutputBytes) throw new ToolError("output byte limit exceeded");
    const first = clipped(left ?? "", half, options.expand, tabsize, cLocale);
    let text = first.text;
    if (marker === " " && options.leftColumn) {
      await append(text + padding(first.column, markerColumn, options.expand, tabsize) + "(" + (left?.endsWith("\n") ? "\n" : ""));
      return;
    }
    if (marker !== " ") text += padding(first.column, markerColumn, options.expand, tabsize) + marker;
    if (right !== undefined && right.length > 0 && right !== "\n") {
      const column = marker === " " ? first.column : markerColumn + 1;
      const second = clipped(right, half, options.expand, tabsize, cLocale, padding(0, rightStart, options.expand, tabsize));
      text += padding(column, rightStart, options.expand, tabsize) + second.text;
    }
    text += left?.endsWith("\n") || right?.endsWith("\n") ? "\n" : "";
    await append(options.color && (marker === "<" || marker === ">")
      ? `${colorCode(marker === "<" ? 31 : 32, options)}${text}${colorCode(0, options)}` : text);
  };
  let scan = 0;
  while (scan < changes.length) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    const edit = changes[scan]!;
    if (edit.kind === " " || edit.ignored) {
      const old: string[] = [], next: string[] = [];
      while (scan < changes.length && (changes[scan]!.kind === " " || changes[scan]!.ignored)) {
        const item = changes[scan++]!;
        if (item.kind !== "+") old.push(item.line);
        if (item.kind !== "-") next.push(item.newLine ?? item.line);
        budget.step(1 + item.line.length);
        { const c = budget.checkpoint(); if (c) await c; }
      }
      for (let index = 0; index < Math.max(old.length, next.length); index++) {
        await row(old[index], next[index], old[index] === undefined ? ")" : next[index] === undefined ? "(" : " ");
        budget.step();
        { const c = budget.checkpoint(); if (c) await c; }
      }
      continue;
    }
    budget.hunk();
    const old: string[] = [], next: string[] = [];
    while (scan < changes.length && changes[scan]!.kind !== " ") {
      const item = changes[scan++]!;
      (item.kind === "-" ? old : next).push(item.line);
      budget.step();
      { const c = budget.checkpoint(); if (c) await c; }
    }
    for (let index = 0; index < Math.max(old.length, next.length); index++) {
      const left = old[index], right = next[index];
      await row(left, right, left === undefined ? ">" : right === undefined ? "<" : !left.endsWith("\n") && right.endsWith("\n") ? "\\" : left.endsWith("\n") && !right.endsWith("\n") ? "/" : "|");
      budget.step(1 + (left?.length ?? 0) + (right?.length ?? 0));
      { const c = budget.checkpoint(); if (c) await c; }
    }
  }
}

export async function script(changes: readonly Edit[], format: "ed" | "forward-ed" | "rcs", budget: Budget, append: (text: string) => void | Promise<void>): Promise<void> {
  const groups: { position: number; old: string[]; next: string[] }[] = [];
  let scan = 0, position = 0;
  while (scan < changes.length) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    if (changes[scan]!.kind === " ") { position++; scan++; continue; }
    const group = { position, old: [] as string[], next: [] as string[] };
    while (scan < changes.length && changes[scan]!.kind !== " ") {
      const edit = changes[scan++]!;
      (edit.kind === "-" ? group.old : group.next).push(edit.line);
      if (edit.kind === "-") position++;
      budget.step();
      { const c = budget.checkpoint(); if (c) await c; }
    }
    budget.hunk();
    if (!changes[scan - 1]!.ignored) groups.push(group);
  }
  if (format === "ed") groups.reverse();
  for (const group of groups) {
    if (format === "rcs") {
      if (group.old.length) await append(`d${group.position + 1} ${group.old.length}\n`);
      if (group.next.length) await append(`a${group.position + group.old.length} ${group.next.length}\n${group.next.join("")}`);
    } else {
      const start = group.position + 1, end = group.position + group.old.length;
      const range = group.old.length > 1 ? `${start}${format === "forward-ed" ? " " : ","}${end}` : `${start}`;
      const address = group.old.length ? range : group.position;
      const command = group.old.length ? group.next.length ? "c" : "d" : "a";
      await append(format === "forward-ed" ? `${command}${address}\n` : `${address}${command}\n`);
      if (group.next.length) {
        let inserted = 0;
        for (const line of group.next) {
          inserted++;
          if (format === "ed" && line === ".\n") {
            await append("..\n.\ns/.//\n");
            if (inserted < group.next.length) await append("a\n");
          } else await append(line);
          budget.step(1 + line.length);
          { const c = budget.checkpoint(); if (c) await c; }
        }
        if (format === "forward-ed" || group.next.at(-1) !== ".\n") await append(".\n");
      }
    }
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
  }
}

export async function ifdef(changes: readonly Edit[], symbol: string, budget: Budget, append: (text: string) => void | Promise<void>): Promise<void> {
  let scan = 0;
  while (scan < changes.length) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    if (changes[scan]!.kind === " ") { await append(changes[scan++]!.line); continue; }
    const old: string[] = [], next: string[] = [];
    while (scan < changes.length && changes[scan]!.kind !== " ") {
      const edit = changes[scan++]!;
      (edit.kind === "-" ? old : next).push(edit.line);
      budget.step();
      { const c = budget.checkpoint(); if (c) await c; }
    }
    budget.hunk();
    if (changes[scan - 1]!.ignored) { await append(old.join("")); continue; }
    await append(`#if${old.length ? "n" : ""}def ${symbol}\n`);
    if (old.length) await append(old.join(""));
    if (old.length && !old[old.length - 1]!.endsWith("\n")) await append("\n");
    if (old.length && next.length) await append(`#else /* ${symbol} */\n`);
    if (next.length) await append(next.join(""));
    if (next.length && !next[next.length - 1]!.endsWith("\n")) await append("\n");
    await append(`#endif /* ${old.length && !next.length ? "! " : ""}${symbol} */\n`);
  }
}
