import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { htmlFormat } from "./index.js";

it.each([
  ["html", '<tr><td>7</td><td>café</td></tr>', [
    { row: 0, column: 1, value: { kind: "string", value: "\ufeff" } },
    { row: 1, column: 0, value: { kind: "number", value: 7 } },
    { row: 1, column: 1, value: { kind: "string", value: "café" } }
  ], []],
  ["htm", '<tr><td rowspan="2" colspan="2">7</td><td>café</td></tr><tr><td>=1+2</td></tr>', [
    { row: 0, column: 1, value: { kind: "string", value: "\ufeff" } },
    { row: 1, column: 0, value: { kind: "number", value: 7 } },
    { row: 1, column: 2, value: { kind: "string", value: "café" } },
    { row: 2, column: 2, formula: "=1+2" }
  ], [{ startRow: 1, startColumn: 0, endRow: 2, endColumn: 1 }]]
])("automatically imports BOM-marked UTF-16LE .%s tables like explicit HTML selection", async (extension, rows, cells, merges) => {
  const bytes = Buffer.from(`\ufeff<html><body><table>${rows}</table></body></html>`, "utf16le");
  const original = Uint8Array.from(bytes);
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  try {
    const input = { kind: "stream" as const, filename: `input.${extension}`, source: [bytes] };
    const explicit = await engine.readWorkbook(input, { importType: "Gnumeric_html:html" }, operation);
    const automatic = await engine.readWorkbook(input, {}, operation);
    expect(automatic.sheets).toEqual(explicit.sheets);
    expect(automatic.sheets[0]!.cells).toMatchObject(cells);
    expect(automatic.sheets[0]!.merges ?? []).toEqual(merges);
    expect(Uint8Array.from(bytes)).toEqual(original);
  } finally { await engine.dispose(); }
});
