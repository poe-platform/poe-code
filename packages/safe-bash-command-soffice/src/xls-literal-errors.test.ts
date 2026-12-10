import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseSimpleSeparatedRows } from "@poe-code/spreadsheet-format-csv/sync-table";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries, createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice sc/qa/unit/data/xls/database.xls (MPL-2.0), revision
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
const original = new Uint8Array(readFileSync(new URL("./fixtures/database.xls", import.meta.url)));
const decoder = new TextDecoder();
const sourceBook = XLSX.read(original, { cellStyles: true });

for (const variant of ["original", "cache", "clean", "empty-cache"]) {
  for (const format of ["csv", "html", "xlsx", "pdf"]) {
    test(`refreshes literal XLS errors (${variant}, ${format})`, async () => {
      const cfb = XLSX.CFB.read(original, { type: "buffer" });
      const stream = XLSX.CFB.find(cfb, "Workbook")!;
      const workbook = Buffer.from(stream.content!);
      for (const offset of [3729, 3757]) {
        assert.equal(workbook.readUInt16LE(offset), 6, "BIFF FORMULA record");
        assert.deepEqual([...workbook.subarray(offset + 26, offset + 28)], [0x1c, 0x2a]);
        if (variant === "cache") workbook.writeDoubleLE(987654, offset + 10);
        if (variant === "clean") workbook.writeUInt16LE(0, offset + 18);
        if (variant === "empty-cache") workbook.set([3, 0, 0, 0, 0, 0, 255, 255], offset + 10);
      }
      stream.content = workbook;
      const input = variant === "original" ? original : new Uint8Array(XLSX.CFB.write(cfb, { type: "buffer" }));
      let reference: Uint8Array | undefined;
      for (const route of ["async", "command"]) {
        const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.xls", input);
        const target = format === "csv" ? "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,2" : format;
        const args = ["--headless", "--convert-to", target, "--outdir", "/out", "/input.xls"];
        let stderr = "";
        const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
        });
        assert.equal(result.exitCode, 0);
        assert.equal("stderr" in result ? result.stderr : stderr, "");
        const path = format === "csv" ? "/out/input-Sheet2.csv" : `/out/input.${format}`;
        const output = route === "async" ? files.get(path)! : await readFuseFile(fs, path);
        if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(reference) : reference);
        reference = output;
        assert.deepEqual(route === "async" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
        if (format === "xlsx") {
          const book = XLSX.read(output.slice(), { cellStyles: true });
          assert.deepEqual(book.SheetNames, sourceBook.SheetNames);
          const sheet = book.Sheets.Sheet2!;
          for (const address of ["A11", "B11"]) {
            assert.equal(sheet[address].t, "e");
            assert.equal(sheet[address].v, 42);
            assert.equal(sheet[address].f, "#N/A");
          }
          assert.equal(sheet.D11.v, 4);
          assert.equal(sheet.E11.v, 2);
          assert.equal(sheet.C17.v, 2);
          for (const name of book.SheetNames) {
            assert.deepEqual((book.Sheets[name]!["!rows"] ?? []).flatMap((row, index) => row?.hidden ? [index] : []),
              (sourceBook.Sheets[name]!["!rows"] ?? []).flatMap((row, index) => row?.hidden ? [index] : []));
          }
        } else if (format === "csv") {
          const rows = parseSimpleSeparatedRows(decoder.decode(output), ",")!;
          assert.deepEqual(rows[10]!.slice(0, 5), ["#N/A", "#N/A", "", "4", "2"]);
          assert.equal(rows[16]![2], "2");
        } else {
          const pdf = format === "pdf" ? PdfDocument.load(output) : undefined;
          const pages = pdf?.getPages().map(page => page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""));
          const text = pages?.join("") ?? decoder.decode(output);
          assert.equal(text.split("#N/A").length - 1, 2);
          assert.ok(!text.includes("987654"));
          if (pages) {
            assert.equal(pages.length, 2);
            assert.equal(pages[0], "Sheet1Page 1Col1Col2Col3Col49101112", "hidden rows remain unprinted");
            assert.ok(pages[1]!.includes("#N/A#N/A42"), "DCOUNT results remain printed");
            assert.ok(pages[1]!.endsWith(">=42"), "constant formula remains printed");
          }
        }
      }
    });
  }
}
