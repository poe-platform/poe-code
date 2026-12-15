import { expect, it } from "vitest";
import { htmlFormat } from "@poe-code/spreadsheet-format-html";
import { createEngine, defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./updates/recalculation.js";

it("imports literal and escaped Unicode-minus HTML numbers while preserving text", async () => {
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  const entries = [
    ["−2", -2], ["−12.5", -12.5], ["−1.25e3", -1250], ["−1.25e-3", -0.00125],
    ["&#8722;2", -2], ["&#x2212;2", -2], ["&minus;2", -2], ["−0", 0],
    ["-2", -2], ["+2", 2], ["0", 0], ["a−2", "a−2"], ["−−2", "−−2"],
    ["−-2", "−-2"], ["−+2", "−+2"], ["'−2", "−2"]
  ] as const;
  try {
    const html = '<html><head><meta charset="utf-8"></head><body><table><tr>' +
      entries.map(([text]) => `<td>${text}</td>`).join("") + "</tr></table></body></html>";
    const book = await engine.readWorkbook({ kind: "stream", filename: "numbers.html",
      source: [new TextEncoder().encode(html)] }, {}, operation);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(entries.map(([, value]) =>
      ({ kind: typeof value === "number" ? "number" : "string", value })));
  } finally { await engine.dispose(); }
});

it("retains numeric cells and COUNT/SUM after its own negative-number HTML export", async () => {
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  try {
    const source = await engine.adoptWorkbook({ sheets: [{ id: "s", name: "Numbers", cells: [-2, -12.5, -1250].map((value, row) =>
      ({ row, column: 0, value: { kind: "number" as const, value } })) }] }, operation);
    const chunks: Uint8Array[] = [];
    await engine.writeWorkbook(source, { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } },
      { exportType: "Gnumeric_html:html40frag" }, operation);
    expect(chunks.map(bytes => new TextDecoder().decode(bytes)).join("")).toContain("&#8722;");
    const book = await engine.readWorkbook({ kind: "stream", filename: "roundtrip.html", source: chunks }, {}, operation);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(source.sheets[0]!.cells.map(cell => cell.value));
    const calculated = recalculateWorkbook({ ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [
      ...sheet.cells,
      ...["=COUNT(A1:A3)", "=SUM(A1:A3)"].map((formula, row) =>
        ({ row, column: 1, formula, formulaDirty: true, value: { kind: "blank" as const } }))
    ] })) }, { ...operation, limits: defaultSsconvertLimits, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
    expect(calculated.sheets[0]!.cells.slice(-2).map(cell => cell.value)).toEqual([
      { kind: "number", value: 3 }, { kind: "number", value: -1264.5 }
    ]);
  } finally { await engine.dispose(); }
});
