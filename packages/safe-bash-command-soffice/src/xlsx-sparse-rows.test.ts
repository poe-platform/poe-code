import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

for (const retained of [false, true]) for (const format of ["csv", "html"]) {
  for (const leading of [false, true]) it(`preserves XLSX row positions (${retained ? "retained" : "buffered"}, ${format}, leading=${leading})`, async () => {
    const row = (r: number, text: string, qty?: number) => `<row r="${r}"><c t="inlineStr"><is><t>${text}</t></is></c>${qty === undefined ? "" : `<c><v>${qty}</v></c>`}</row>`;
    const bytes = createStoredZipArchive({ "xl/worksheets/sheet1.xml": new TextEncoder().encode(
      `<worksheet><sheetData>${leading ? "" : row(1, "Quarterly report")}${row(3, "item")}${row(4, "apples", 3)}${row(5, "pears", 4)}<row r="6"/>${row(7, "total", 7)}<row r="8"></row></sheetData></worksheet>`
    ) });
    const args = ["--headless", "--convert-to", format, "/gaps.xlsx"];
    let output: Uint8Array;
    if (retained) {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/gaps.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(filesystem, `/gaps.${format}`);
    } else {
      const files = new Map([["/gaps.xlsx", bytes]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      output = files.get(`/gaps.${format}`)!;
    }
    const text = new TextDecoder().decode(output);
    if (format === "csv") assert.equal(text, `${leading ? "" : "Quarterly report"},\n,\nitem,\napples,3\npears,4\n,\ntotal,7\n`);
    else {
      const rows = parseHtmlBlocks(text).find(block => block.kind === "table")!.rows!;
      assert.equal(rows.length, 7); // The trailing empty row does not extend HTML output.
      assert.deepEqual(rows[1], [""]);
      assert.deepEqual(rows[5], [""]);
      assert.deepEqual(rows[6], ["total", "7"]);
      if (leading) assert.deepEqual(rows[0], [""]);
    }
  });
}
