import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {runSofficeCli} from "./index.js";

it("prints XLSX headings and gridlines across horizontal pages", async () => {
  const input = await readFile(new URL("./fixtures/print-decorations/DateFormatTests.xlsx", import.meta.url));
  const files = new Map<string, Uint8Array>([["/input.xlsx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/out/input.pdf")!;
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 3);
  for (let page = 0; page < 3; page++) {
    const display = pdf.getPage(page).evaluateDisplayList();
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.startsWith(["ABC1234", "AB123456789", "CD123456789"][page]!), text);
    assert.ok(display.paths.length > (page === 0 ? 10 : 90), "cell gridlines must be painted");
  }
  assert.deepEqual(files.get("/input.xlsx"), input);
});
