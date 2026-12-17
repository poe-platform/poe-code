import type { ByteSource } from "safe-bash-contracts/io";
import { escapeText } from "safe-bash-contracts/escaping";
import { widthOf } from "safe-bash-command-column/display";
import { unsigned, type Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { cellText, decimalNumber, emitted } from "./cells.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import type { Writer } from "./writer.js";

export async function* chartRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const options = args.options!, scanner = scope.open(args.inputs[0]!, args);
  const header = await scanner.next();
  if (!header) return;
  scope.own(header.free);
  let retained = 0;
  const hold = (size: number): void => { budget.hold(size); retained += size; };
  scope.own(() => budget.release(retained));
  hold(header.cells.reduce((size, cell) => size + cell.decoded.length * 16 + 64, 0));
  const label = (text: string): string => escapeText(text, "diagnostic");
  const names = header.cells.map((cell, index) => args.noHeaders ? String(index) : label(cellText(cell.decoded.view(), budget)));
  const select = async (text: string): Promise<number[]> => resolveSelection(await parseSelection(text, budget), header.cells.map(cell => cell.decoded.view()), args.noHeaders, budget);
  const one = async (text: string): Promise<number> => {
    const selected = await select(text);
    if (selected.length !== 1) throw new XanError("expected one chart column");
    return selected[0]!;
  };
  const number = (text: string): number => {
    const value = decimalNumber(text, budget);
    if (value === undefined) throw new XanError("could not parse chart value");
    return value;
  };
  const integer = async (key: string, fallback: number): Promise<number> => {
    const value = Number(await unsigned(options.get(key) ?? String(fallback), key, budget));
    if (!Number.isSafeInteger(value) || value < 1) throw new XanError(`${key} must be a positive safe integer`);
    return value;
  };
  const width = (text: string): number => { let result = 0; for (const char of text) { budget.work(); result += widthOf(char.codePointAt(0)!); } return result; };
  const pad = (text: string, columns: number): string => {
    let output = "", size = 0;
    for (const char of text) { budget.work(); const next = widthOf(char.codePointAt(0)!); if (size + next > columns) break; output += char; size += next; }
    return output + " ".repeat(columns - size);
  };
  const formatted = (value: number): string => value.toLocaleString("en-US", { maximumSignificantDigits: 6 });
  const rows: string[][] = [];
  let row = args.noHeaders ? header : await scanner.next();
  try {
    while (row) {
      if (row.width !== header.width) throw new XanError("inconsistent field count");
      hold(row.cells.reduce((size, cell) => size + cell.decoded.length * 16 + 64, 32));
      rows.push(row.cells.map(cell => cellText(cell.decoded.view(), budget)));
      row.free(); row = await scanner.next();
    }
  } finally { row?.free(); await scanner.close(); }
  if (!rows.length) return;
  if (args.command === "hist") {
    const columns = await integer("cols", 80);
    const labelColumn = await one(options.get("label") ?? "value"), valueColumn = await one(options.get("value") ?? "count");
    const fieldColumn = names.indexOf(options.get("field") ?? "field"), unit = options.get("unit") ?? "";
    const groups = new Map<string, { label: string; value: number }[]>();
    for (const row of rows) {
      const name = fieldColumn < 0 ? options.get("name") ?? "unknown" : row[fieldColumn]!;
      if (!groups.has(name)) { hold(name.length * 2 + 64); groups.set(name, []); }
      hold(64); groups.get(name)!.push({ label: label(row[labelColumn]!), value: number(row[valueColumn]!) });
    }
    for (const [name, bars] of groups) {
      let sum = 0, maximum = -Infinity, countWidth = 0, labelWidth = 0;
      for (const bar of bars) { budget.work(); sum += bar.value; maximum = Math.max(maximum, bar.value); countWidth = Math.max(countWidth, width(formatted(bar.value))); labelWidth = Math.max(labelWidth, width(bar.label)); }
      const domain = options.get("domain-max") ?? "max";
      const max = domain === "max" ? maximum : domain === "sum" ? sum : number(domain);
      if (max <= 0 || !Number.isFinite(sum)) throw new XanError("histogram domain must be positive and finite");
      yield* emitted(await writer.text(`\nHistogram for ${label(name)} (bars: ${formatted(bars.length)}, sum: ${formatted(sum)}${unit}, max: ${formatted(maximum)}${unit}):\n\n`), budget);
      if (columns < 30) throw new XanError("You did not provide enough --cols to print anything!");
      const remaining = columns - (options.has("hide-percent") ? 0 : 8);
      labelWidth = Math.min(Math.floor(remaining * 0.4), labelWidth);
      const barWidth = remaining - countWidth - width(unit) - labelWidth - 4;
      if (barWidth < 1) throw new XanError("not enough columns for histogram labels");
      const glyphs = options.get("bar-size") === "small" ? ["╸", "━"] : options.get("bar-size") === "large" ? [..."▏▎▍▌▋▊▉█"] : ["■"];
      if (options.has("bar-size") && !["small", "medium", "large"].includes(options.get("bar-size")!)) throw new XanError("invalid bar size");
      hold(columns * 8);
      for (const bar of bars) {
        budget.work(columns);
        const size = Math.max(0, Math.min(barWidth, bar.value / max * barWidth));
        let drawing = glyphs.at(-1)!.repeat(Math.floor(size));
        if (size % 1 >= Number.EPSILON) drawing += glyphs[Math.floor((glyphs.length - 1) * (size % 1))];
        drawing = drawing.padEnd(barWidth, " ");
        const percent = options.has("hide-percent") ? "" : ` ${(bar.value / sum * 100).toFixed(2).padStart(6)}%`;
        yield* emitted(await writer.text(`${pad(bar.label, labelWidth)} |${formatted(bar.value).padStart(countWidth)}${unit}${percent}|${drawing}|\n`), budget);
      }
    }
    yield* emitted(await writer.text("\n"), budget); return;
  }
  if (args.command === "heatmap") {
    const labelColumn = await one(options.get("label") ?? "0");
    const columns = options.has("values") ? await select(options.get("values")!) : names.map((_, index) => index).filter(index => index !== labelColumn);
    if (columns.includes(labelColumn)) throw new XanError("label column cannot be a heatmap value");
    const height = await integer("size", 1), cellWidth = await integer("width", height * 2);
    const normalize = options.get("normalize") ?? "full";
    if (!["full", "row", "col"].includes(normalize)) throw new XanError("invalid heatmap normalization");
    hold(rows.length * columns.length * 16 + columns.length * 64);
    const values = rows.map(row => columns.map(index => row[index] === "" ? undefined : number(row[index]!)));
    let min = Infinity, max = -Infinity, labelWidth = 0;
    const minima = columns.map(() => Infinity), maxima = columns.map(() => -Infinity);
    for (let index = 0; index < values.length; index++) {
      labelWidth = Math.max(labelWidth, width(label(rows[index]![labelColumn]!)) + 1);
      for (let column = 0; column < columns.length; column++) {
        budget.work(); const value = values[index]![column]; if (value === undefined) continue;
        min = Math.min(min, value); max = Math.max(max, value); minima[column] = Math.min(minima[column]!, value); maxima[column] = Math.max(maxima[column]!, value);
      }
    }
    labelWidth = Math.min(24, labelWidth);
    const lineWidth = labelWidth + columns.length * cellWidth;
    hold(lineWidth * 8); budget.work(lineWidth);
    yield* emitted(await writer.text(" ".repeat(labelWidth) + columns.map(index => pad(names[index]!, cellWidth)).join("") + "\n"), budget);
    for (let index = 0; index < rows.length; index++) {
      let rowMin = Infinity, rowMax = -Infinity;
      if (normalize === "row") for (const value of values[index]!) if (value !== undefined) { budget.work(); rowMin = Math.min(rowMin, value); rowMax = Math.max(rowMax, value); }
      for (let line = 0; line < height; line++) {
        budget.work(lineWidth);
        let text = line === 0 ? pad(label(rows[index]![labelColumn]!), labelWidth) : " ".repeat(labelWidth);
        for (let column = 0; column < columns.length; column++) {
          const value = values[index]![column];
          const low = options.has("min") ? number(options.get("min")!) : normalize === "row" ? rowMin : normalize === "col" ? minima[column]! : min;
          const high = options.has("max") ? number(options.get("max")!) : normalize === "row" ? rowMax : normalize === "col" ? maxima[column]! : max;
          const ratio = high === low ? 0.5 : Math.max(0, Math.min(1, ((value ?? low) - low) / (high - low)));
          text += (options.has("ascii") && value !== undefined ? "░▒▓█"[Math.min(3, Math.floor(ratio * 4))]! : " ").repeat(cellWidth);
        }
        yield* emitted(await writer.text(text + "\n"), budget);
      }
    }
    yield* emitted(await writer.text("\n"), budget); return;
  }
  const xColumn = await one(args.selection), yColumn = await one(args.rightSelection!);
  const columns = await integer("cols", 80), height = (await integer("rows", 30)) - 1;
  if (columns < 8 || height < 4) throw new XanError("plot dimensions are too small");
  hold(rows.length * 32 + columns * height * 64);
  const points = rows.map(row => [number(row[xColumn]!), number(row[yColumn]!)] as const);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const [x, y] of points) { budget.work(); xMin = Math.min(xMin, x); xMax = Math.max(xMax, x); yMin = Math.min(yMin, y); yMax = Math.max(yMax, y); }
  xMin = options.has("x-min") ? number(options.get("x-min")!) : xMin; xMax = options.has("x-max") ? number(options.get("x-max")!) : xMax;
  yMin = options.has("y-min") ? number(options.get("y-min")!) : yMin; yMax = options.has("y-max") ? number(options.get("y-max")!) : yMax;
  if (xMin > xMax || yMin > yMax) throw new XanError("invalid plot bounds");
  if (xMin === xMax) { xMin -= 0.5; xMax += 0.5; } if (yMin === yMax) { yMin -= 0.5; yMax += 0.5; }
  const ticks = (min: number, max: number, count: number): string[] => {
    const step = (max - min) / Math.max(1, count), power = 10 ** Math.floor(Math.log10(step)), error = step / power;
    const interval = power * (error >= Math.sqrt(50) ? 10 : error >= Math.sqrt(10) ? 5 : error >= Math.sqrt(2) ? 2 : 1);
    if (!Number.isFinite(max - min) || !Number.isFinite(interval) || interval <= 0) throw new XanError("plot range cannot be represented");
    const first = Math.ceil(min / interval), length = Math.floor(max / interval) - first + 1;
    budget.bound("maxColumns", length);
    const result: string[] = [];
    for (let index = 0; index < length; index++) { budget.work(); budget.hold(64); result.push(formatted(Number(((first + index) * interval).toPrecision(12)))); }
    return result.length >= 2 ? result : [formatted(min), formatted(max)];
  };
  const plotHeight = height - 2;
  const divisor = plotHeight % 5 === 0 ? 5 : plotHeight % 4 === 0 ? 4 : plotHeight % 6 === 0 ? 6 : plotHeight % 3 === 0 ? 3 : 5;
  const yTicks = ticks(yMin, yMax, await integer("y-ticks", Math.max(3, Math.floor(plotHeight / divisor))));
  let margin = 0; for (const tick of yTicks) margin = Math.max(margin, width(tick));
  const sample = ticks(xMin, xMax, 15); let sampleWidth = 0; for (const tick of sample) sampleWidth = Math.max(sampleWidth, width(tick));
  const xTicks = ticks(xMin, xMax, await integer("x-ticks", Math.max(2, Math.floor((columns - width(yTicks[0]!) - 1) / (sampleWidth + 4)))));
  const plotWidth = columns - margin - 1;
  if (plotWidth < 2) throw new XanError("plot labels leave no drawing space");
  const grid = Array.from({ length: height }, () => Array<string>(columns).fill(" "));
  const put = (x: number, y: number, text: string): void => { for (const char of text) { budget.work(); if (x >= 0 && x < columns && y >= 0 && y < height) grid[y]![x] = char; x++; } };
  for (let y = 0; y < plotHeight; y++) grid[y]![margin] = "│";
  for (let index = 0; index < yTicks.length; index++) {
    const y = plotHeight - 1 - Math.floor(index * (plotHeight - 1) / (yTicks.length - 1));
    put(margin - yTicks[index]!.length, y, yTicks[index]!); grid[y]![margin] = "┼";
  }
  put(margin, plotHeight, "└" + "─".repeat(plotWidth));
  for (let index = 0; index < xTicks.length; index++) {
    const tick = xTicks[index]!, x = margin + Math.floor(index * (columns - 1 - margin) / (xTicks.length - 1));
    if (index) grid[plotHeight]![x] = "┼";
    put(index === 0 ? Math.max(0, x - tick.length) : index === xTicks.length - 1 ? columns - tick.length : x - Math.floor(tick.length / 2), plotHeight + 1, tick);
  }
  put(margin + 1, 0, names[yColumn]!); put(columns - names[xColumn]!.length, plotHeight - 1, names[xColumn]!);
  const marker = options.get("marker") ?? "braille";
  if (!["braille", "dot", "block", "bar", "halfblock"].includes(marker)) throw new XanError("unknown plot marker");
  const horizontal = marker === "braille" ? 2 : 1, vertical = marker === "braille" ? 4 : marker === "halfblock" ? 2 : 1;
  const dots = new Map<number, number>();
  const paint = (x: number, y: number): void => {
    budget.work();
    if (x < 0 || x >= plotWidth * horizontal || y < 0 || y >= plotHeight * vertical) return;
    const col = Math.floor(x / horizontal), line = Math.floor(y / vertical), key = line * plotWidth + col;
    if (marker === "braille") {
      const bits = [[1, 8], [2, 16], [4, 32], [64, 128]];
      const value = (dots.get(key) ?? 0) | bits[y % 4]![x % 2]!;
      if (!dots.has(key)) budget.hold(64); dots.set(key, value); grid[line]![margin + 1 + col] = String.fromCodePoint(0x2800 + value);
    } else if (marker === "halfblock") {
      const value = (dots.get(key) ?? 0) | (y % 2 ? 2 : 1);
      if (!dots.has(key)) budget.hold(64); dots.set(key, value); grid[line]![margin + 1 + col] = value === 3 ? "█" : value === 1 ? "▀" : "▄";
    } else grid[line]![margin + 1 + col] = marker === "dot" ? "•" : marker === "bar" ? "▄" : "█";
  };
  let previous: readonly [number, number] | undefined;
  for (const [x, y] of points) {
    if (x < xMin || x > xMax || y < yMin || y > yMax) { previous = undefined; continue; }
    const px = Math.round((x - xMin) / (xMax - xMin) * (plotWidth * horizontal - 1)), py = Math.round((yMax - y) / (yMax - yMin) * (plotHeight * vertical - 1));
    if (options.has("line") && previous) {
      const steps = Math.max(Math.abs(px - previous[0]), Math.abs(py - previous[1]));
      for (let step = 0; step <= steps; step++) { paint(Math.round(previous[0] + (px - previous[0]) * step / Math.max(1, steps)), Math.round(previous[1] + (py - previous[1]) * step / Math.max(1, steps))); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint; }
    } else paint(px, py);
    previous = [px, py];
  }
  for (const line of grid) yield* emitted(await writer.text(line.join("") + "\n"), budget);
}
