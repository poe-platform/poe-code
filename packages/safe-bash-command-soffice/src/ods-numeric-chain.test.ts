import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/tdf133688_dont_save_precedents_to_xlsx.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
// Original SHA256: 80f32fc119858ad88dacc7a5b91ceae1b938d34f9bde268669de83f22893533d.
// Edited controls change only A1 from 4 to 2; uncached controls remove formula
// results. Tracing arrows are removed from all controls: their unsupported
// rendering is independent of calculation. Other ZIP members remain intact.
for (const variant of ["original", "edited", "uncached", "edited-uncached"]) {
  for (const target of ["csv", "html", "pdf", "xlsx", "all-csv"]) {
    it(`refreshes the ODS numeric dependency chain (${variant}, ${target})`, async () => {
      const source = await readFile(new URL(`./fixtures/numeric-chain-${variant}.ods`, import.meta.url));
      const before = Buffer.from(source);
      const values = variant.startsWith("edited") ? [2, 10, 13, 7, 13] : [4, 20, 23, 9, 23];
      for (const route of ["map", "file", "command"]) {
        const files = new Map<string, Uint8Array>([["/input.ods", source]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.ods", source);
        const format = target === "all-csv" ? "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1" : target;
        const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
        let stderr = "";
        const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
        const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
          ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        assert.equal("stderr" in result ? result.stderr : stderr, "");
        const path = target === "all-csv" ? "/out/input-Munkalap1.csv" : `/out/input.${target}`;
        const output = route === "map" ? files.get(path)! : await readFuseFile(fs, path);
        assert.deepEqual(source, before);
        if (target === "pdf") {
          const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
          const rows = [...new Set(glyphs.map(g => g.baselineY))].sort((a, b) => b - a)
            .map(y => glyphs.filter(g => g.baselineY === y).sort((a, b) => a.bbox[0] - b.bbox[0]).map(g => g.unicode).join(""));
          assert.ok(rows.includes(values.slice(0, 3).join("")), JSON.stringify(rows));
          assert.ok(rows.includes(values.slice(3).join("")), JSON.stringify(rows));
        } else {
          const book = XLSX.read(output.slice(), { type: "array" });
          const sheet = book.Sheets[book.SheetNames[0]!]!;
          for (const [i, address] of ["A1", "C1", "E1", "A4", "C4"].entries())
            assert.equal(sheet[address]?.v, values[i], `${route}: ${address}`);
          assert.equal(sheet.A2?.v, 5);
          assert.equal(sheet.C2?.v, 3);
          assert.equal(sheet.A3?.v, undefined);
          if (target === "xlsx") {
            assert.deepEqual(book.SheetNames, ["Munkalap1", "Sheet2"]);
            for (const [address, formula] of [["C1", "A1*A2"], ["E1", "C1+C2"], ["A4", "SUM(A1:A2)"], ["C4", "MAX(A4,E1)"]])
              assert.equal(sheet[address!]?.f, formula);
            assert.equal(sheet.C5?.v, 19);
          }
        }
      }
    });
  }
}

it("refreshes negative aggregates and nested function errors", async () => {
  const formulas = ["SUM([.A1:.B1])", "MAX([.A1:.B1])", "SUM([.A1];1/0)",
    "MAX([.A1];1/0)", "SUM([.A1];DAY(2))", "MAX([.A1];MISSING())", "SUM([.A1];&quot;2&quot;)"];
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
    <office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
    <table:table-cell office:value-type="float" office:value="-4"/><table:table-cell office:value-type="float" office:value="-5"/>
    ${formulas.map(formula => `<table:table-cell table:formula="of:=${formula}" office:value-type="float" office:value="99"/>`).join("")}
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  for (const target of ["csv", "xlsx"]) {
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(["--convert-to", target, "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const book = XLSX.read(files.get(`/input.${target}`)!.slice());
    const sheet = book.Sheets[book.SheetNames[0]!]!;
    assert.equal(sheet.C1?.v, -9);
    assert.equal(sheet.D1?.v, -4);
    for (const address of ["E1", "F1"]) assert.equal(sheet[address]?.w ?? sheet[address]?.v, "#DIV/0!");
    assert.equal(sheet.G1?.v, -3);
    assert.equal(sheet.H1?.w ?? sheet.H1?.v, "#NAME?");
    assert.equal(sheet.I1?.w ?? sheet.I1?.v, "#VALUE!");
  }
});
