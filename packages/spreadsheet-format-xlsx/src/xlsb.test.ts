import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { xlsxFormat } from "./index.js";

it.each(["xlsx", "csv"])("automatically imports XLSB and exports %s through the registered provider", async format => {
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/xlsb/poi-sample.xlsb", import.meta.url)));
  const engine = createEngine({ formats: [xlsxFormat, csvFormat] });
  const chunks: Uint8Array[] = [];
  try {
    await engine.convert({ input: { kind: "stream", filename: "input.xlsb", source: [bytes] }, recalc: true,
      exportType: format === "xlsx" ? "Gnumeric_Excel:xlsx2" : "Gnumeric_stf:stf_csv",
      ...(format === "csv" ? { exportOptions: ["sheet=Sheet1"] } : {}),
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } }
    }, { signal: new AbortController().signal });
    const output = Buffer.concat(chunks);
    if (format === "csv") expect(output.toString("utf8")).toBe(
      "Lorem,111\nipsum,222\ndolor,333\nsit,444\namet,555\nconsectetuer,666\nadipiscing,777\nelit,888\nNunc,999\nat,4995\n");
    else {
      const book = read(output);
      expect(book.SheetNames).toEqual(["Sheet1", "rich test", "Sheet3"]);
      expect(book.Sheets.Sheet1!.B10).toMatchObject({ t: "n", v: 4995, f: "SUM(B1:B9)" });
      expect(book.Sheets["rich test"]!.A1.v).toBe("The quick brown fox jumps over the lazy dog");
    }
  } finally { await engine.dispose(); }
});
