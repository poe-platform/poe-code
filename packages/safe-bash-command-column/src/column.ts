import { utf8ByteLength } from "safe-bash-byte-engine";
import { type CommandDefinition, type CommandResult } from "safe-bash-contracts";
import { cell, decode, fields, validateScalar, whitespace, type Cell } from "./display.js";
import { ColumnInputs, diagnostics, type ColumnBudget } from "./internal.js";
import { helpText, parse, settings, usage, type ColumnCommandsOptions, type ParsedOptions } from "./options.js";
import { configuredTable, simpleTable } from "./layout.js";
import { PackedRows, tableOutput } from "./table.js";

async function fillOutput(rows: readonly Cell[], options: ParsedOptions, budget: ColumnBudget): Promise<void> {
  let maximum = 0;
  for (const row of rows) { { const s = budget.step(); if (s) await s; } maximum = Math.max(maximum, row.width); }
  const stride = (Math.floor(maximum / 8) + 1) * 8;
  const columns = Math.max(1, Math.min(rows.length, Math.floor(options.width / stride)));
  const height = Math.ceil(rows.length / columns);
  for (let rowIndex = 0; rowIndex < height; rowIndex++) {
    for (let columnIndex = 0; columnIndex < columns; columnIndex++) {
      { const s = budget.step(); if (s) await s; }
      const index = options.across ? rowIndex * columns + columnIndex : columnIndex * height + rowIndex;
      if (index >= rows.length) break;
      const entry = rows[index]!;
      await budget.text(entry.text);
      const next = options.across ? index + 1 : index + height;
      if (columnIndex + 1 < columns && next < rows.length) {
        await budget.padding(stride / 8 - Math.floor(entry.width / 8), "\t");
      }
    }
    await budget.text("\n");
  }
}

export function createColumnCommand(options: ColumnCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "column", description: "Bounded UTF-8 table and list column layout", async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const diagnostic = diagnostics(context, limits.maxDiagnosticBytes);
    let inputs: ColumnInputs | undefined, failed = false, reporting = false;
    let result: CommandResult = { exitCode: 0 };
    let rejection: { error: unknown } | undefined;
    try {
      try {
        const parsed = parse(context.args, limits, context.env);
        inputs = new ColumnInputs(context, limits);
        const budget = inputs.budget;
        if (parsed.help) await budget.text(helpText);
        else if (parsed.version) await budget.text("column (safe-bash virtual implementation)\n");
        else {
          const hideTokens = parsed.selectors.hide ? parsed.selectors.hide.split(",") : [];
          const isColumnHidden = (index: number, count: number): boolean => {
            if (parsed.definitions[index]?.flags.includes("hide")) return true;
            const col = index + 1;
            let lastVisible = count - 1;
            while (lastVisible >= 0 && parsed.definitions[lastVisible]?.flags.includes("hide")) lastVisible--;
            for (const token of hideTokens) {
              if (token === "-" || token === "0") return true;
              if (token === "-1" && index === lastVisible) return true;
              if (token && Array.from(token).every(ch => ch >= "0" && ch <= "9") && Number(token) === col) return true;
              const dash = token.indexOf("-", 1);
              if (dash >= 0) {
                const startPart = token.slice(0, dash), endPart = token.slice(dash + 1);
                if (startPart && endPart && [startPart, endPart].every(p => Array.from(p).every(ch => ch >= "0" && ch <= "9"))) {
                  const firstCol = Number(startPart), lastCol = Number(endPart);
                  if (col >= firstCol && col <= lastCol) return true;
                }
              }
            }
            return false;
          };
          const isColumnNamed = (index: number): boolean => parsed.definitions.length
            ? Boolean(parsed.definitions[index]?.named && parsed.definitions[index]?.name)
            : index < parsed.names.length;
          if (parsed.table) {
            for (const character of parsed.outputSeparator) { { const s = budget.step(); if (s) await s; } validateScalar(character, true); }
            if (parsed.separator) for (const character of parsed.separator) { { const s = budget.step(); if (s) await s; } if (!whitespace(character)) validateScalar(character); }
          }
          const rows: Cell[][] = [], entries: Cell[] = [], widths: number[] = [];
          const packed = parsed.table && !parsed.json && !parsed.names.length && !parsed.definitions.length && simpleTable(parsed)
            ? new PackedRows(budget) : undefined;
          // Only unconditional separators provide a safe output lower bound;
          // hidden/reordered and JSON tables remain bounded by retention caps.
          const separatorBytes = parsed.table && !parsed.json && !parsed.order
            && !parsed.selectors.hide && !parsed.definitions.some(definition => definition.flags.includes("hide"))
            ? utf8ByteLength(parsed.outputSeparator) : undefined;
          let rowCount = 0, cellCount = 0, exitCode = 0;
          for (const file of parsed.files) {
            { const s = budget.step(); if (s) await s; }
            let reader;
            try { reader = await inputs.open(file); }
            catch (error) {
              if (budget.executionFailure) throw budget.executionFailure.reason;
              inputs.signal.throwIfAborted();
              reporting = true;
              await diagnostic(error);
              reporting = false;
              exitCode = 1;
              continue;
            }
            while (true) {
              const rBytes = reader.next();
              const bytes = rBytes instanceof Promise ? await rBytes : rBytes;
              if (bytes === undefined) break;
              budget.check(++rowCount, limits.maxRows, "rows");
              { const w = budget.work(bytes.length); if (w) await w; }
              const text = decode(bytes);
              budget.releaseBytes(bytes);
              let empty = !text.length;
              if (!empty && whitespace(text[0]!)) {
                empty = true;
                for (const character of text) { { const s = budget.step(); if (s) await s; } if (!whitespace(character)) { empty = false; break; } }
              }
              if (empty) {
                if (parsed.keepEmpty) {
                  if (separatorBytes !== undefined) budget.project(1);
                  if (parsed.table) {
                    budget.retain(0);
                    (packed ?? rows).push([]);
                  }
                  else {
                    budget.check(++cellCount, limits.maxCells, "cells");
                    budget.retain(0);
                    entries.push({ text: "", width: 0 });
                  }
                }
                continue;
              }
              const rValues = parsed.table ? fields(text, parsed.separator, budget, limits.maxCells - cellCount, parsed.columnLimit, separatorBytes) : [text];
              const values = rValues instanceof Promise ? await rValues : rValues;
              if (parsed.table && !values.length) continue;
              budget.check(values.length, limits.maxCells - cellCount, "cells");
              if (!parsed.table) budget.retain(text.length);
              if (parsed.json) {
                const count = Math.max(values.length, parsed.names.length);
                for (let index = 0; index < values.length; index++) {
                  if (!isColumnNamed(index) && !isColumnHidden(index, count)) {
                    usage(`line ${rows.length + 1}: for JSON the name of the column ${index + 1} is required`);
                  }
                }
              }
              cellCount += values.length;
              const row: Cell[] = parsed.table ? [] : entries;
              for (let index = 0; index < values.length; index++) {
                const rEntry = cell(values[index]!, budget);
                const entry = rEntry instanceof Promise ? await rEntry : rEntry;
                row.push(parsed.json ? { text: values[index]!, width: entry.width } : entry);
                widths[index] = Math.max(widths[index] ?? 0, entry.width);
              }
              if (parsed.table) (packed ?? rows).push(row);
            }
          }
          if (parsed.table) {
            if ((packed ?? rows).length && !widths.length && !parsed.names.length) exitCode = 1;
            else if (packed) {
              if (packed.length) {
                { const w = budget.work(widths.length); if (w) await w; }
                await tableOutput(packed, widths, parsed.outputSeparator, budget);
              }
            }
            else await configuredTable(rows, widths, parsed, budget, limits.maxCells - cellCount);
          }
          else if (entries.length) await fillOutput(entries, parsed, budget);
          result = { exitCode };
        }
        await inputs?.budget.flushOutput();
      } catch (error) {
        failed = true;
        if (inputs?.budget.executionFailure) throw inputs.budget.executionFailure.reason;
        context.signal.throwIfAborted();
        if (reporting) throw error;
        await diagnostic(error);
        result = { exitCode: 1 };
      }
    } catch (error) {
      rejection = { error };
    }
    if (inputs) {
      let cleanupFailure: { error: unknown } | undefined;
      try { await inputs.close(); }
      catch (error) { cleanupFailure = { error }; }
      if (inputs.budget.executionFailure) throw inputs.budget.executionFailure.reason;
      context.signal.throwIfAborted();
      if (cleanupFailure && !failed) throw cleanupFailure.error;
    }
    if (rejection) throw rejection.error;
    return result;
  } };
}
