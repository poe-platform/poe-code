import { cell, widthOf, type Cell } from "./display.js";
import type { ColumnBudget } from "./internal.js";
import { usage, type ParsedOptions } from "./options.js";
import { buildTree, treeRows, type Tree } from "./tree.js";
import { jsonOutput, tableOutput } from "./table.js";

const hide = 1, truncate = 2, wrap = 4, noextreme = 8, right = 16, strictwidth = 32;
const columnFlags: Readonly<Record<string, number>> = { hide, truncate, wrap, noextreme, right, strictwidth };

async function selected(list: string, count: number, names: readonly string[], budget: ColumnBudget, flags: Uint8Array, named: readonly boolean[], flag?: string): Promise<number[]> {
  if (!list) return [];
  const groups = flag !== undefined;
  { const w = budget.work(count + names.length); if (w) await w; }
  if (groups && list === "0") return Array.from({ length: count }, (_, index) => index);
  const nameIndices = new Map<string, number>();
  for (let index = 0; index < names.length; index++) if (!nameIndices.has(names[index]!)) nameIndices.set(names[index]!, index);
  let lastVisible = count - 1;
  const result = new Set<number>();
  const resolve = (value: string): number => {
    let index: number;
    if (value === "-1") {
      index = lastVisible;
    }
    else if (value && Array.from(value).every(character => character >= "0" && character <= "9")) index = Number(value) - 1;
    else index = nameIndices.get(value) ?? -1;
    if (index < 0 || index >= count) usage(`undefined column name '${value}'`);
    return index;
  };
  for (const value of list.split(",")) {
    { const s = budget.step(); if (s) await s; }
    if (!value) continue;
    if (value === "-1") {
      // Earlier entries in a hide list are already hidden for this selector.
      // Reuse the cursor so each hidden suffix column is visited at most once.
      while (lastVisible >= 0 && ((flags[lastVisible]! & hide) || flag === "hide" && result.has(lastVisible))) {
        { const s = budget.step(); if (s) await s; }
        lastVisible--;
      }
    }
    if (groups && value === "-") {
      { const w = budget.work(count); if (w) await w; }
      for (let index = 0; index < count; index++) if (!named[index]) result.add(index);
    } else {
      const dash = value.indexOf("-", 1);
      if (groups && dash >= 0 && [value.slice(0, dash), value.slice(dash + 1)].every(part => part && Array.from(part).every(character => character >= "0" && character <= "9"))) {
        const first = Math.max(0, Number(value.slice(0, dash)) - 1);
        const last = Math.min(count, Number(value.slice(dash + 1))) - 1;
        await budget.work(Math.max(0, last - first + 1));
        for (let index = first; index <= last; index++) result.add(index);
      } else result.add(resolve(value));
    }
  }
  return [...result];
}

async function fitWidths(rows: readonly Cell[][], columns: readonly number[], widths: number[], minimum: readonly number[], flags: Uint8Array, options: ParsedOptions, budget: ColumnBudget): Promise<void> {
  if (options.width === 0) return;
  const separatorWidth = (await cell(options.outputSeparator, budget)).width;
  let total = separatorWidth * Math.max(0, columns.length - 1);
  const statistics: { average: number; deviation: number; maximum: number }[] = [];
  for (const index of columns) {
    total += widths[index]!;
    let sum = 0, maximum = 0;
    for (const row of rows) { { const s = budget.step(); if (s) await s; } const width = row[index]?.width ?? 0; sum += width; maximum = Math.max(maximum, width); }
    const average = Math.floor(sum / rows.length);
    let squareSum = 0;
    for (const row of rows) { { const s = budget.step(); if (s) await s; } squareSum += ((row[index]?.width ?? 0) - average) ** 2; }
    const deviation = rows.length > 1 ? Math.sqrt(squareSum / (rows.length - 1)) : 0;
    statistics[index] = { average, deviation, maximum };
  }
  const sorted = [...columns].sort((first, second) => {
    const a = statistics[first]!, b = statistics[second]!;
    return a.average + 3 * a.deviation - b.average - 3 * b.deviation;
  }).reverse();
  const minima = [...minimum];
  if (options.maxout) {
    let minTotal = columns.reduce((sum, index) => sum + minima[index]!, separatorWidth * (columns.length - 1));
    for (const index of columns) if (minTotal > options.width && minima[index]! > 0) { minima[index]!--; minTotal--; }
  }
  for (let stage = 0; total > options.width && stage <= 6;) {
    const before = total;
    for (let position = 0; position < sorted.length && total > options.width; position++) {
      { const s = budget.step(); if (s) await s; }
      const index = sorted[position]!, width = widths[index]!, min = minima[index]!;
      if (!width || width <= min) continue;
      const stat = statistics[index]!, extreme = flags[index]! & noextreme;
      const trunc = flags[index]! & (truncate | wrap);
      if (stage === 0 && (position !== 0 || !trunc && !extreme)) continue;
      if (stage === 1 && (!extreme || stat.deviation < stat.average / 2)) continue;
      if (stage === 2 && !extreme) continue;
      if (stage <= 2 && stat.deviation < 1) continue;
      if (stage === 3 && stat.deviation < stat.average / 2) continue;
      if (stage === 3 || stage === 4) {
        const hint = options.definitions[index]?.width ?? 0;
        if (!trunc || hint <= 0 || hint >= 1 || width < Math.floor(hint * options.width) || stat.deviation < 1) continue;
      }
      if (stage === 5 && (!(trunc || extreme) || stat.deviation < stat.average / 2.2)) continue;
      if (stage === 6 && !trunc && !extreme) continue;
      const reduction = stage <= 4
        ? Math.min(total - options.width, Math.max(0, width - Math.max(min, Math.floor(stat.average + stat.deviation))))
        : Math.min(width - min, position === 0 ? 3 : 1);
      // util-linux's unsigned width subtraction treats an oversized statistical target as a request to remove the overflow.
      const amount = stage <= 4 && Math.floor(stat.average + stat.deviation) > width
        ? Math.min(width, total - options.width) : reduction;
      widths[index] = width - amount;
      if (amount && !widths[index] && (!extreme || trunc)) flags[index]! |= hide;
      total -= amount;
    }
    if (total === before) stage++;
  }
  if (total < options.width) {
    for (const index of sorted) {
      { const s = budget.step(); if (s) await s; }
      if (!(flags[index]! & noextreme) || flags[index]! & hide) continue;
      const maximum = statistics[index]!.maximum;
      if (!widths[index] && !maximum) continue;
      const add = maximum ? Math.min(options.width - total, maximum - widths[index]!) : options.width - total;
      widths[index]! += add;
      total += add;
      if (total === options.width) break;
    }
    if (options.maxout && total < options.width) {
      const extra = options.width - total, each = Math.floor(extra / sorted.length), remainder = extra % sorted.length;
      for (let position = 0; position < sorted.length; position++) widths[sorted[position]!]! += each + (position < remainder ? 1 : 0);
    } else if (total < options.width) {
      const last = columns.at(-1)!;
      if (!(flags[last]! & right)) widths[last]! += options.width - total;
    }
  }
}

async function fragments(entry: Cell, width: number, truncate: boolean, budget: ColumnBudget): Promise<Cell[]> {
  const result: Cell[] = [];
  let start = 0, offset = 0, used = 0;
  for (const character of entry.text) {
    { const s = budget.step(); if (s) await s; }
    const size = widthOf(character.codePointAt(0)!);
    if (used + size > width && offset > start) {
      result.push({ text: entry.text.slice(start, offset), width: used });
      if (truncate) return result;
      start = offset; used = 0;
    }
    if (truncate && used + size > width) break;
    used += size; offset += character.length;
  }
  if (offset > start) result.push({ text: entry.text.slice(start, offset), width: used });
  return result;
}

export function simpleTable(options: ParsedOptions): boolean {
  return !options.tree && !options.order && !options.maxout && !options.headerRepeat && Object.values(options.selectors).every(value => !value) && !options.definitions.some(definition => definition.flags.length || definition.width);
}

export async function configuredTable(rows: readonly Cell[][], naturalWidths: readonly number[], options: ParsedOptions, budget: ColumnBudget, remainingCells: number): Promise<void> {
  if (!rows.length) return;
  const count = Math.max(naturalWidths.length, options.names.length);
  { const w = budget.work(count); if (w) await w; }
  const flags = new Uint8Array(count);
  const named = Array.from({ length: count }, (_, index) => options.definitions.length ? options.definitions[index]?.named ?? false : index < options.names.length);
  for (let index = 0; index < options.definitions.length; index++) {
    for (const flag of options.definitions[index]!.flags) flags[index]! |= columnFlags[flag === "trunc" ? "truncate" : flag]!;
  }
  for (const [flag, list] of Object.entries(options.selectors)) {
    for (const index of await selected(list, count, options.names, budget, flags, named, flag)) flags[index]! |= columnFlags[flag]!;
  }
  if (!options.selectors.noextreme) {
    for (let index = count - 1; index >= 0; index--) if (!(flags[index]! & hide)) { flags[index]! |= noextreme; break; }
  }
  const ordered = await selected(options.order, count, options.names, budget, flags, named);
  const included = new Set(ordered);
  for (let index = 0; index < count; index++) if (!included.has(index)) ordered.push(index);
  const columns = ordered.filter(index => !(flags[index]! & hide));
  let tree: Tree | undefined, treeColumn = 0;
  if (options.tree) {
    const indices: number[] = [];
    for (const selector of [options.tree, options.treeId, options.treeParent]) {
      const resolved = await selected(selector, count, options.names, budget, flags, named);
      if (resolved.length !== 1) usage("tree options require a single column");
      indices.push(resolved[0]!);
    }
    treeColumn = indices[0]!;
    tree = await buildTree(rows, indices[1]!, indices[2]!, budget);
  }
  if (options.json) {
    await jsonOutput(rows, options.names, options.tableName, budget, columns, options.definitions, tree);
    return;
  }
  if (!columns.length) {
    if (options.names.length && !options.noHeadings) await budget.text("\n");
    for (let index = 0; index < rows.length; index++) await budget.text("\n");
    return;
  }
  if (tree) {
    rows = await treeRows(rows, tree, treeColumn, !(flags[treeColumn]! & hide), budget, remainingCells - options.names.length);
    const widths = [...naturalWidths];
    for (const row of rows) {
      { const s = budget.step(); if (s) await s; }
      widths[treeColumn] = Math.max(widths[treeColumn] ?? 0, row[treeColumn]?.width ?? 0);
    }
    naturalWidths = widths;
  }
  budget.check(options.names.length, remainingCells, "cells");
  const headings: Cell[] = [];
  const widths = [...naturalWidths];
  // Unwrapped noextreme cells can overflow a zero-width column without being hidden.
  const minimum: number[] = Array.from({ length: count }, (_, index) =>
    naturalWidths[index] && (!(flags[index]! & noextreme) || flags[index]! & (truncate | wrap)) ? 1 : 0);
  for (let index = 0; index < options.names.length; index++) {
    const heading = await cell(options.names[index]!, budget);
    headings.push(heading);
    const hint = options.definitions[index]?.width ?? 0;
    const relative = options.maxout && hint > 0 && hint < 1 ? Math.floor(hint * options.width) : 0;
    if (relative) budget.check(relative, budget.columnLimits.maxWidth, "width");
    minimum[index] = Math.max(1, heading.width, relative - (index === count - 1 ? 0 : 1));
    const natural = widths[index] ?? 0;
    widths[index] = natural < minimum[index]! && !(flags[index]! & strictwidth)
      ? Math.max(natural, heading.width, relative - (index === count - 1 ? 0 : 1))
      : hint >= 1 && natural < Math.floor(hint) && minimum[index]! < Math.floor(hint) ? Math.floor(hint) : natural;
  }
  if (simpleTable(options)) {
    await tableOutput(options.noHeadings || !headings.length ? rows : [headings, ...rows], widths, options.outputSeparator, budget);
    return;
  }
  await fitWidths(rows, columns, widths, minimum, flags, options, budget);
  for (let position = columns.length - 1; position >= 0; position--) if (flags[columns[position]!]! & hide) columns.splice(position, 1);
  const separatorWidth = (await cell(options.outputSeparator, budget)).width;
  let lines = 0, nextHeader = 0;
  const emit = async (row: readonly Cell[]): Promise<void> => {
    { const w = budget.work(columns.length); if (w) await w; }
    let pieces: Cell[][] | undefined;
    let height = 1;
    for (const index of columns) {
      const entry = row[index];
      if (!entry || entry.width <= widths[index]! || !(flags[index]! & (wrap | truncate))) continue;
      const parts = await fragments(entry, widths[index]!, !!(flags[index]! & truncate) || row === headings, budget);
      (pieces ??= [])[index] = parts;
      height = Math.max(height, parts.length);
    }
    for (let line = 0; line < height; line++) {
      let indent = 0;
      for (let position = 0; position < columns.length; position++) {
        { const s = budget.step(); if (s) await s; }
        const index = columns[position]!, parts = pieces?.[index];
        const entry = parts ? parts[line] : line === 0 ? row[index] : undefined;
        const width = widths[index] ?? 0, alignedRight = flags[index]! & right, last = position + 1 === columns.length;
        const gap = Math.max(0, width - (entry?.width ?? 0));
        if (alignedRight && entry?.text) await budget.padding(gap);
        if (entry) await budget.text(entry.text);
        if (!last || options.maxout) {
          if (!alignedRight || !entry?.text) await budget.padding(gap);
          if (!alignedRight && (entry?.width ?? 0) > width) {
            await budget.text("\n"); lines++;
            await budget.padding(indent + width);
          }
          if (!last) await budget.text(options.outputSeparator);
        }
        indent += width + separatorWidth;
      }
      await budget.text("\n"); lines++;
    }
    budget.batchOutput = true;
  };
  const header = async (): Promise<void> => { await emit(headings); nextHeader = lines + 24; };
  try {
    if (headings.length && !options.noHeadings) await header();
    for (let index = 0; index < rows.length; index++) {
      await emit(rows[index]!);
      if (options.headerRepeat && headings.length && !options.noHeadings && index + 1 < rows.length && lines >= nextHeader) await header();
    }
  } catch (error) {
    budget.context.signal.throwIfAborted();
    // Earlier admitted fragments must reach the sink before a later limit error.
    await budget.flushOutput();
    throw error;
  }
  await budget.flushOutput();
}
