import { escapeText } from "safe-bash-contracts/escaping";
import type { ByteSource } from "safe-bash-contracts/io";
import { widthOf } from "safe-bash-command-column/display";
import { parseArguments, unsigned, type Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { cellText, decimalNumber, emitted } from "./cells.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import type { Writer } from "./writer.js";

async function defaults(text: string, budget: Budget): Promise<ReadonlyMap<string, string>> {
  budget.add("maxArgumentBytes", await budget.textSize(text));
  budget.hold(text.length * 4);
  const words = ["view"];
  let word = "", quote = "", started = false;
  const flush = (): void => {
    if (started) { budget.bound("maxArgs", words.length + 1); budget.hold(32); words.push(word); word = ""; started = false; }
  };
  for (let i = 0; i < text.length; i++) {
    budget.work();
    const char = text[i]!;
    if (char === "\\" && quote !== "'") {
      const next = text[++i];
      if (next === undefined) throw new XanError("unfinished XAN_VIEW_ARGS escape");
      if (next !== "\n") { word += next; started = true; }
    } else if (quote) {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (" \t\r\n".includes(char)) flush();
    else { word += char; started = true; }
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
  }
  if (quote) throw new XanError("unterminated XAN_VIEW_ARGS quote");
  flush();
  const parsed = await parseArguments(words, "/", budget);
  const accepted = new Set(["theme", "pager", "limit", "rainbow", "significance", "hide-index", "hide-info", "color", "frame-intensity", "repeat-headers", "reveal-whitespace"]);
  return new Map([...parsed.options!].filter(([name]) => accepted.has(name)));
}

interface Cell { text: string; width: number; numeric: boolean; color: number }

export async function viewRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): Promise<ByteSource> {
  const options = new Map(args.options);
  if (!options.has("ignore-env") && scope.context.env.XAN_VIEW_ARGS) {
    for (const [name, value] of await defaults(scope.context.env.XAN_VIEW_ARGS, budget)) if (!options.has(name)) options.set(name, value);
  }
  const theme = (options.get("theme") ?? "table").toLowerCase();
  if (!["table", "borderless", "compact", "rounded", "slim", "striped"].includes(theme)) throw new XanError(`unknown "${theme}" theme!`);
  const toggle = (name: string): string => {
    const value = options.get(name) ?? "auto";
    if (!["auto", "never", "always"].includes(value)) throw new XanError(`invalid --${name}: ${value}`);
    return value;
  };
  const terminal = !args.output && (scope.context.shellPredicates?.terminal(1) ?? false);
  if (terminal && options.has("pager") && !options.has("no-pager")) throw new XanError("pager execution is unavailable in the sandbox");
  const colorMode = toggle("color");
  const color = colorMode === "always" || colorMode === "auto" && terminal && !scope.context.env.NO_COLOR;
  const reveal = toggle("reveal-whitespace");
  const whitespace = reveal === "always" || reveal === "auto" && color;
  const repeat = toggle("repeat-headers");
  const intensity = options.get("frame-intensity") ?? "high";
  if (!["low", "medium", "high"].includes(intensity)) throw new XanError("invalid --frame-intensity");
  const limit = options.has("all") ? 0n : await unsigned(options.get("limit") ?? "100", "--limit", budget);
  const significance = options.has("significance") ? Number(await unsigned(options.get("significance")!, "--significance", budget)) : undefined;
  if (significance !== undefined && (significance < 1 || significance > 100)) throw new XanError("--significance must be between 1 and 100");
  const separator = options.get("thousands-sep");
  if (separator !== undefined && (separator.length !== 1 || separator.charCodeAt(0) < 32 || separator.charCodeAt(0) > 126)) throw new XanError("invalid --thousands-sep");
  const terminalCols = Number(scope.context.env.COLUMNS);
  const available = terminal && Number.isSafeInteger(terminalCols) && terminalCols > 0 ? terminalCols : 80;
  const colsText = options.get("cols");
  let cols = available;
  if (colsText !== undefined) {
    const ratio = colsText.endsWith("%");
    const number = decimalNumber(ratio ? colsText.slice(0, -1) : colsText, budget);
    if (number === undefined || number < 0) throw new XanError("invalid --cols");
    cols = ratio ? Math.floor(available * number / 100) : colsText.includes(".") ? Math.floor(available * number) : number;
    if (!Number.isSafeInteger(cols)) throw new XanError("invalid --cols");
  }
  if (options.has("expand")) cols = Infinity;
  const borders = theme === "table" || theme === "rounded";
  const rules = borders || theme === "slim";
  const padding = theme === "compact" || theme === "striped" ? "" : " ";
  const index = !options.has("hide-index");
  const headers = !args.noHeaders && !options.has("hide-headers");
  return (async function* (): ByteSource {
  const scanner = scope.open(args.inputs[0]!, args);
  let row = await scanner.next();
  let retained = 0;
  const hold = (size: number): void => { budget.hold(size); retained += size; };
  const measure = (text: string): number => {
    let width = 0;
    for (const character of text) { budget.work(); width += widthOf(character.codePointAt(0)!); }
    return width;
  };
  const cell = (text: string, heading = false): Cell => {
    const numeric = !heading && decimalNumber(text, budget) !== undefined;
    const tint = !text ? 2 : numeric ? 36 : text === "true" || text === "false" ? 35 : 32;
    if (!heading && !text) text = "<empty>";
    else if (numeric) {
      if (significance !== undefined && (text.includes(".") || text.toLowerCase().includes("e"))) text = String(Number(Number(text).toPrecision(significance)));
      if (separator !== undefined) {
        const parts = text.split(".");
        const integer = parts[0]!;
        const sign = integer.startsWith("-") || integer.startsWith("+") ? integer[0]! : "";
        const digits = integer.slice(sign.length);
        let grouped = "";
        for (let i = 0; i < digits.length; i++) { budget.work(); if (i && (digits.length - i) % 3 === 0) grouped += separator; grouped += digits[i]; }
        text = sign + grouped + (parts.length > 1 ? "." + parts[1] : "");
      }
    }
    if (whitespace) {
      const start = text.length - text.trimStart().length, end = text.trimEnd().length;
      text = [...text].map((char, i) => char === " " && (i < start || i >= end) ? "·" : char === "\n" ? "↵" : char === "\r" ? "␍" : char === "\t" ? "→" : char).join("");
    }
    text = escapeText(text, "diagnostic");
    return { text, width: measure(text), numeric, color: tint };
  };
  const fit = (value: Cell, width: number, right = false): string => {
    budget.work(width);
    let text = value.text, used = value.width;
    if (used > width) {
      text = ""; used = 0;
      for (const char of value.text) {
        budget.work();
        const size = widthOf(char.codePointAt(0)!);
        if (used + size > Math.max(0, width - 1)) break;
        used += size; text += char;
      }
      if (width > 0) { text += "…"; used++; }
    }
    const spaces = " ".repeat(Math.max(0, width - used));
    return right ? spaces + text : text + spaces;
  };
  const paint = (text: string, code: string | number): string => color ? `\u001b[${code}m${text}\u001b[0m` : text;
  try {
    if (!row) throw new XanError("either input is completely empty or piped process errored upstream!");
    const expected = row.width;
    hold(expected * 64);
    const selected = await resolveSelection(await parseSelection(args.selection, budget), row.cells.map(value => value.decoded.view()), args.noHeaders, budget);
    const right = options.has("right") ? await resolveSelection(await parseSelection(options.get("right")!, budget), selected.map(i => row!.cells[i]!.decoded.view()), args.noHeaders, budget) : [];
    const titles: Cell[] = [];
    if (index) { hold(64); titles.push(cell(borders ? "-" : " ", true)); }
    for (const i of selected) {
      const bytes = row.cells[i]!.decoded.view(); hold(bytes.length * 32 + 128);
      titles.push(cell(args.noHeaders ? String(i) : cellText(bytes, budget), true));
    }
    const widths = titles.map(value => Math.max(1, value.width));
    const align = titles.map(() => false);
    const records: Cell[][] = [];
    if (!args.noHeaders) { row.free(); row = await scanner.next(); }
    while (row && (limit === 0n || BigInt(records.length) < limit)) {
      if (row.width !== expected) throw new XanError("inconsistent field count");
      hold(titles.length * 64 + 32);
      const cells: Cell[] = [];
      if (index) cells.push(cell(String(records.length), true));
      for (const i of selected) {
        const bytes = row.cells[i]!.decoded.view(); hold(bytes.length * 32 + 128);
        cells.push(cell(cellText(bytes, budget)));
      }
      for (let i = 0; i < cells.length; i++) {
        widths[i] = Math.max(widths[i]!, cells[i]!.width);
        if (!(index && i === 0)) align[i] = align[i] || cells[i]!.numeric || right.includes(i - (index ? 1 : 0));
      }
      records.push(cells);
      row.free(); row = await scanner.next();
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    }
    const more = row !== undefined;
    row?.free(); row = undefined;
    await scanner.close();
    const terminalRows = Number(scope.context.env.LINES);
    const repeatHeaders = repeat === "always" || repeat === "auto" && (!terminal || !Number.isSafeInteger(terminalRows) || terminalRows < records.length + 8);
    // Cap the widest cells first; omit trailing columns only when even one cell per column cannot fit.
    const shown = widths.map((width, i) => ({ i, width }));
    const overhead = (count: number): number => Math.max(0, count - 1) * (padding.length * 2 + 1) + (borders ? 2 + padding.length * 2 : 0);
    let omitted = false;
    while (shown.length && overhead(shown.length) + shown.length + (omitted ? padding.length * 2 + 2 : 0) > cols) { budget.work(); shown.pop(); omitted = true; }
    const marker = omitted && shown.length ? padding.length * 2 + 2 : 0;
    const widthBudget = Math.max(0, cols - overhead(shown.length) - marker);
    if (shown.reduce((sum, col) => sum + col.width, 0) > widthBudget) {
      let low = 1, high = shown.reduce((max, col) => Math.max(max, col.width), 0);
      while (low < high) {
        budget.work(shown.length);
        const mid = Math.ceil((low + high) / 2);
        if (shown.reduce((sum, col) => sum + Math.min(col.width, mid), 0) <= widthBudget) low = mid;
        else high = mid - 1;
      }
      let remaining = widthBudget - shown.reduce((sum, col) => sum + Math.min(col.width, low), 0);
      for (const col of shown) { const original = col.width; col.width = Math.min(original, low); if (remaining && col.width < original) { col.width++; remaining--; } }
    }
    const renderedWidth = shown.reduce((sum, col) => sum + col.width, 0) + overhead(shown.length) + marker;
    // Reserve padding and ANSI expansion before building each output line.
    hold((renderedWidth + titles.length * 32 + 1) * 16);
    const frame = (text: string): string => paint(text, intensity === "low" ? "2;90" : intensity === "medium" ? 90 : 2);
    const rule = (position: "top" | "middle" | "bottom"): string => {
      if (!shown.length) return "";
      if (!rules) return " ".repeat(renderedWidth);
      const horizontal = shown.map((col, i) => "─".repeat(col.width + (borders || i > 0 ? padding.length : 0) + (borders || i < shown.length - 1 || omitted ? padding.length : 0)));
      if (omitted) horizontal.push("─".repeat(1 + padding.length + (borders ? padding.length : 0)));
      const joint = position === "top" ? "┬" : position === "bottom" ? "┴" : "┼";
      const corners = position === "top" ? (theme === "rounded" ? ["╭", "╮"] : ["┌", "┐"]) : position === "bottom" ? (theme === "rounded" ? ["╰", "╯"] : ["└", "┘"]) : ["├", "┤"];
      return frame((borders ? corners[0] : "") + horizontal.join(joint) + (borders ? corners[1] : ""));
    };
    const line = (cells: Cell[], heading = false, stripe = false): string => {
      if (!shown.length) return cols ? "…" : "";
      const parts = shown.map(({ i, width }) => {
        const value = cells[i]!;
        const text = fit(value, width, !heading && align[i]);
        return paint(text, index && i === 0 ? 2 : heading ? 1 : options.has("rainbow") ? [31, 32, 33, 34, 35, 36][i % 6]! : value.color);
      });
      if (omitted) parts.push(frame("…"));
      const vertical = rules ? "│" : " ";
      const result = (borders ? frame(vertical + padding) : "") + parts.join(frame(padding + vertical + padding)) + (borders ? frame(padding + vertical) : "");
      return theme === "striped" && stripe ? paint(result, "48;5;235") : result;
    };
    const info = (): string => {
      const count = shown.filter(col => !index || col.i !== 0).length;
      const name = escapeText(options.get("name") ?? (args.inputs[0] === "-" ? "<stdin>" : args.inputs[0]!), "diagnostic");
      return `Displaying ${paint(omitted ? `${count}/${selected.length}` : String(selected.length), 36)} col${titles.length > 2 ? "s" : ""} from ${paint(`${records.length}${more ? " first" : ""} rows`, 36)} of ${paint(name, 2)}`;
    };
    yield* emitted(await writer.text("\n"), budget);
    if (!options.has("hide-info")) yield* emitted(await writer.text(info() + "\n"), budget);
    yield* emitted(await writer.text(rule("top") + "\n"), budget);
    if (headers) {
      yield* emitted(await writer.text(line(titles, true) + "\n"), budget);
      if (rules) yield* emitted(await writer.text(rule("middle") + "\n"), budget);
    }
    for (let i = 0; i < records.length; i++) yield* emitted(await writer.text(line(records[i]!, false, i % 2 === 0) + "\n"), budget);
    if (more) yield* emitted(await writer.text(line(titles.map(() => ({ text: "…", width: 1, numeric: false, color: 2 }))) + "\n"), budget);
    if (repeatHeaders && headers) {
      if (rules) yield* emitted(await writer.text(rule("middle") + "\n"), budget);
      yield* emitted(await writer.text(line(titles, true) + "\n"), budget);
    }
    yield* emitted(await writer.text(rule("bottom") + "\n"), budget);
    if (repeatHeaders && !options.has("hide-info")) yield* emitted(await writer.text(info() + "\n"), budget);
    yield* emitted(await writer.text("\n"), budget);
  } finally { row?.free(); budget.release(retained); await scanner.close(); }
  })();
}
