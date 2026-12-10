import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { xlsxFormat } from "./index.js";

it("preserves currency numbers and formats through CSV to XLSX and back", async () => {
  const engine = createEngine({ formats: [csvFormat, xlsxFormat] });
  const operation = { signal: new AbortController().signal };
  const xlsx: Uint8Array[] = [], csv: Uint8Array[] = [];
  try {
    await engine.convert({
      input: { kind: "stream", filename: "money.csv", source: [new TextEncoder().encode("a,€5\nb,5 €\nc,£3\nd,¥500\ncontrol,$5\n")] },
      exportType: "Gnumeric_Excel:xlsx2",
      destination: { kind: "stream", sink: { async write(bytes) { xlsx.push(bytes); } } }
    }, operation);
    const book = await engine.readWorkbook({ kind: "stream", filename: "money.xlsx", source: xlsx }, {}, operation);
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => ({ value: cell.value, format: cell.format }))).toEqual([
      { value: { kind: "number", value: 5 }, format: "[$€-2]0" },
      { value: { kind: "number", value: 5 }, format: "[$€-2]0" },
      { value: { kind: "number", value: 3 }, format: "£0" },
      { value: { kind: "number", value: 500 }, format: "¥0" },
      { value: { kind: "number", value: 5 }, format: "$#,##0_);[Red]($#,##0)" }
    ]);
    await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) { csv.push(bytes); } } },
      { exportType: "Gnumeric_stf:stf_csv" }, operation);
    expect(new TextDecoder().decode(Buffer.concat(csv))).toBe("a,5\nb,5\nc,3\nd,500\ncontrol,5\n");
  } finally { await engine.dispose(); }
});
