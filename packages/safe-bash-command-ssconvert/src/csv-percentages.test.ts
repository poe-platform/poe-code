import { expect, it } from "vitest";
import { createEngine } from "./core.js";
import { csvFormat } from "./formats/csv.js";
import { htmlFormat } from "./formats/html.js";
import { xlsxFormat } from "./formats/xlsx.js";

it.each(["xlsx", "html"])("keeps mixed CSV percentages precise in %s output", async extension => {
  const engine = createEngine({ formats: [csvFormat, htmlFormat, xlsxFormat] });
  const operation = { signal: new AbortController().signal };
  const output: Uint8Array[] = [];
  try {
    await engine.convert({
      input: { kind: "stream", filename: "rates.csv", source: [new TextEncoder().encode(
        "key,value\ntax rate,12.5%\nfee rate,0.5%\ndiscount,5%\nregion,EU\n"
      )] },
      exportType: extension === "xlsx" ? "Gnumeric_Excel:xlsx" : "Gnumeric_html:html40",
      destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } }
    }, operation);
    if (extension === "html") {
      const html = output.map(bytes => new TextDecoder().decode(bytes)).join("");
      for (const value of ["12.50%", "0.50%", "5.00%"])
        expect(html).toContain(`>${value}</td>`);
    } else {
      const book = await engine.readWorkbook({ kind: "stream", filename: "rates.xlsx", source: output }, {}, operation);
      expect(book.sheets[0]!.cells.filter(cell => cell.column === 1 && cell.row >= 1 && cell.row <= 3)).toMatchObject([
        { value: { kind: "number", value: 0.125 }, format: "0.00%" },
        { value: { kind: "number", value: 0.005 }, format: "0.00%" },
        { value: { kind: "number", value: 0.05 }, format: "0.00%" }
      ]);
    }
  } finally { await engine.dispose(); }
});
