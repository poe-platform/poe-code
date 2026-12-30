import { colorCode } from "./diff-output.js";
import { portableWidth } from "safe-bash-command-fold";
import type { IndexedDocument } from "safe-bash-diff-engine/document";
import { ToolError, type Budget } from "safe-bash-diff-engine/shared";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import type { DiffFlags } from "./diff-options.js";
import { documentText } from "./indexed-normalization.js";

export interface IndexedGroup { oldStart: number; newStart: number; oldCount: number; newCount: number; ignored?: boolean }
type GroupReader = (index: number) => Promise<IndexedGroup>;
type Append = (bytes: Uint8Array) => Promise<void>;

export async function renderEd(next: IndexedDocument, count: number, group: GroupReader, format: "ed" | "forward-ed", budget: Budget, append: Append): Promise<void> {
  for (let index = 0; index < count; index++) {
    const change = await group(format === "ed" ? count - index - 1 : index);
    budget.hunk();
    if (change.ignored) continue;
    const start = change.oldStart + 1, end = change.oldStart + change.oldCount;
    const range = change.oldCount > 1 ? `${start}${format === "forward-ed" ? " " : ","}${end}` : `${start}`;
    const address = change.oldCount ? range : change.oldStart;
    const command = change.oldCount ? change.newCount ? "c" : "d" : "a";
    await append(encodeBytes(format === "forward-ed" ? `${command}${address}\n` : `${address}${command}\n`));
    let dot = false;
    for (let row = 0; row < change.newCount; row++) {
      const bounds = await next.line(change.newStart + row);
      dot = format === "ed" && bounds.end - bounds.start === 2 && (await next.data.read(8 + bounds.start, 1))[0] === 46;
      if (dot) {
        await append(encodeBytes("..\n.\ns/.//\n"));
        if (row + 1 < change.newCount) await append(encodeBytes("a\n"));
      } else for await (const bytes of next.range(bounds.start, bounds.end)) await append(bytes);
    }
    if (change.newCount && !dot) await append(encodeBytes(".\n"));
  }
}

async function clipped(document: IndexedDocument, position: number, width: number, expand: boolean, utf8: boolean, append: Append, tabsize: number, cLocale: boolean, indent?: () => Promise<void>): Promise<number> {
  const bounds = await document.line(position);
  let column = 0, inputColumn = 0, pending = "";
  outer: for await (const text of documentText(document, bounds.start, bounds.end, utf8)) {
    for (const character of text) {
      if (character === "\n") break outer;
      if (character === "\r") {
        await append(encodeBytes(pending + character, utf8 ? "utf8" : "latin1"));
        pending = "";
        await indent?.();
        column = 0;
        inputColumn = 0;
        continue;
      }
      const cells = character === "\0" || character === "\u0007" || character === "\f" || character === "\v" ? 0
        : cLocale && character >= "\u0080" ? 0 : character < "\u00a0" || character === "\u00ad" ? 1 : portableWidth(character.codePointAt(0)!);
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
        pending += " ".repeat(next - column);
      } else pending += character === "\t" && expand ? " ".repeat(next - column) : character;
      column = next;
      if (pending.length >= 4096) { await append(encodeBytes(pending, utf8 ? "utf8" : "latin1")); pending = ""; }
    }
  }
  if (pending) await append(encodeBytes(pending, utf8 ? "utf8" : "latin1"));
  return column;
}

export async function renderSideBySide(old: IndexedDocument, next: IndexedDocument, count: number, group: GroupReader, options: DiffFlags, budget: Budget, append: Append): Promise<void> {
  const tabsize = options.tabsize ?? 8;
  let half = Math.max(0, Math.floor((options.width - 3) / 2)), rightStart = options.width - half;
  if (!options.expand) {
    rightStart = Math.floor((options.width + tabsize + 3) / (2 * tabsize)) * tabsize;
    half = Math.max(0, Math.min(rightStart - 3, options.width - rightStart));
    if (half === 0) rightStart = options.width;
  }
  const markerColumn = Math.max(0, Math.floor((half + rightStart - 1) / 2));
  const utf8 = old.validUtf8 && next.validUtf8;
  const env = budget.context.env;
  const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
  const cLocale = ctype === "C" || ctype === "POSIX";
  const padding = async (column: number, target: number) => {
    const tabs = options.expand ? 0 : Math.max(0, Math.floor(target / tabsize) - Math.floor(column / tabsize));
    const spaces = Math.max(0, target - (tabs ? (Math.floor(column / tabsize) + tabs) * tabsize : column));
    for (const [character, total] of [["\t", tabs], [" ", spaces]] as const) {
      for (let offset = 0; offset < total; offset += 4096) {
        const size = Math.min(4096, total - offset);
        budget.step(size);
        const checkpoint = budget.checkpoint();
        if (checkpoint) await checkpoint;
        await append(encodeBytes(character.repeat(size)));
      }
    }
  };
  const terminated = async (document: IndexedDocument, position: number | undefined) => {
    if (position === undefined) return false;
    const bounds = await document.line(position);
    return (await document.data.read(8 + bounds.end - 1, 1))[0] === 10;
  };
  const row = async (left: number | undefined, right: number | undefined, common: boolean) => {
    if (common && left !== undefined && right !== undefined && options.suppressCommon) return;
    if (options.width > budget.limits.maxOutputBytes) throw new ToolError("output byte limit exceeded");
    const leftLf = await terminated(old, left), rightLf = await terminated(next, right);
    const marker = common ? left === undefined ? ")" : right === undefined ? "(" : " "
      : left === undefined ? ">" : right === undefined ? "<" : !leftLf && rightLf ? "\\" : leftLf && !rightLf ? "/" : "|";
    const colored = options.color && (marker === "<" || marker === ">");
    if (colored) await append(encodeBytes(colorCode(marker === "<" ? 31 : 32, options)));
    const column = left === undefined ? 0 : await clipped(old, left, half, options.expand, utf8, append, tabsize, cLocale);
    if (marker === " " && options.leftColumn) {
      await padding(column, markerColumn);
      await append(encodeBytes("(" + (leftLf ? "\n" : "")));
      return;
    }
    if (marker !== " ") { await padding(column, markerColumn); await append(encodeBytes(marker)); }
    if (right !== undefined) {
      const bounds = await next.line(right);
      if (bounds.end - bounds.start > Number(rightLf)) {
        await padding(marker === " " ? column : markerColumn + 1, rightStart);
        await clipped(next, right, half, options.expand, utf8, append, tabsize, cLocale,
          () => padding(0, rightStart));
      }
    }
    if (leftLf || rightLf) await append(encodeBytes("\n"));
    if (colored) await append(encodeBytes(colorCode(0, options)));
  };
  let oldPosition = 0, newPosition = 0;
  for (let index = 0; index <= count;) {
    let change: IndexedGroup | undefined;
    while (index < count) {
      const candidate = await group(index++);
      if (!candidate.ignored) { change = candidate; break; }
    }
    const oldEnd = change?.oldStart ?? old.length, newEnd = change?.newStart ?? next.length;
    while (oldPosition < oldEnd || newPosition < newEnd) {
      await row(oldPosition < oldEnd ? oldPosition++ : undefined, newPosition < newEnd ? newPosition++ : undefined, true);
    }
    if (!change) break;
    budget.hunk();
    for (let offset = 0; offset < Math.max(change.oldCount, change.newCount); offset++) {
      await row(offset < change.oldCount ? change.oldStart + offset : undefined,
        offset < change.newCount ? change.newStart + offset : undefined, false);
    }
    oldPosition = change.oldStart + change.oldCount;
    newPosition = change.newStart + change.newCount;
  }
}
