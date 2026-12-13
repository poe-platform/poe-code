import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { expect, it } from "vitest";
import gnumericFormat from "./providers/xml.js";

// Native Gnumeric 1.12.56 gzip workbook; values independently recalculated by
// LibreOffice 24.2.7.2. The engine suite covers the full input-mutation matrix.
it("converts native Gnumeric gzip formulas using the installed XLSX format", async () => {
  const input = await readFile(new URL("../fixtures/gnumeric-standard-formulas.gnumeric", import.meta.url));
  const engine = createEngine({ formats: [gnumericFormat, xlsxFormat] });
  const output: Uint8Array[] = [];
  try {
    await engine.convert({
      input: { kind: "stream", filename: "input.gnumeric", source: [input] },
      destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
      exportType: "Gnumeric_Excel:xlsx2", recalc: true
    }, { signal: new AbortController().signal });
    const sheet = read(Buffer.concat(output), { xlfn: true }).Sheets.Summary!;
    expect(Array.from({ length: 10 }, (_, row) => sheet[`B${row + 1}`]?.v))
      .toEqual([20, 10, 14, 2, 22, 2, 2, 2, 2, 76]);
    expect([sheet.B4?.f, sheet.B6?.f, sheet.B7?.f, sheet.B9?.f]).toEqual([
      "OFFSET('Data Ω'!$A$1,'Data Ω'!$A$4,0)",
      "IF('Data Ω'!A5,'Data Ω'!A1,'Data Ω'!A3)",
      "SUM(OFFSET('Data Ω'!$A$1,0,0,'Data Ω'!A4+1,1))",
      "INDEX('Data Ω'!A1:A3,'Data Ω'!A4+1)"
    ]);
  } finally { await engine.dispose(); }
});
