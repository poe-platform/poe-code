import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// sc/qa/unit/data/ods/tdf88782_AutofillLinearNumbersInMergedCells.ods,
// with only cached formula values and formula display paragraphs removed.
const input = readFileSync(new URL("./fixtures/merged-covered-values.ods", import.meta.url));

it("retains covered values and recalculates merged-cell totals through both soffice APIs", async () => {
  for (const format of ["csv", "xlsx", "pdf"]) {
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      if (format === "csv") {
        const rows = new TextDecoder().decode(output).trimEnd().split("\n").map(row => row.replaceAll("\r", "").split(","));
        assert.equal(rows.length, 52);
        assert.equal(rows[21]![31], "78");
        for (const [row, value] of [[11, 4], [12, 5], [13, 6], [17, 10], [18, 11], [19, 12]]) assert.equal(rows[row!]![32], String(value));
      } else if (format === "xlsx") {
        const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!);
        assert.equal(xml.split("<mergeCell ").length - 1, 182);
        assert.equal(xml.split("<v>").length - 1 + xml.split("<is>").length - 1, 267);
        assert.ok(xml.includes("<v>78</v>"));
      } else {
        const pdf = PdfDocument.load(output);
        assert.ok(pdf.getPage(4).extractText().includes("78"));
        const original = readFileSync(new URL("./fixtures/merged-autofill.ods", import.meta.url));
        const cachedFiles = new Map([["/cached.ods", original]]);
        assert.equal((await runSofficeCli(["--convert-to", "pdf", "/cached.ods"], cachedFiles)).exitCode, 0);
        const cached = PdfDocument.load(cachedFiles.get("/cached.pdf")!);
        assert.equal(pdf.pageCount, cached.pageCount);
        for (let page = 0; page < pdf.pageCount; page++) {
          assert.equal(pdf.getPage(page).extractText(), cached.getPage(page).extractText());
          assert.deepEqual(pdf.getPage(page).evaluateDisplayList().paths, cached.getPage(page).evaluateDisplayList().paths);
        }
      }
    }
  }
});
