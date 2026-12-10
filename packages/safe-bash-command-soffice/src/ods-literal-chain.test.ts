import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice core chart2/qa/extras/data/ods/tdf96161.ods (MPL-2.0),
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// Controls change A2's formula from 25 to 30, then remove the chart, remove
// formula caches, or replace A2 with a numeric input. Other ZIP members are intact.
for (const variant of ["input", "edited", "edited-nochart", "edited-uncached", "numeric-input"]) {
  for (const target of ["xlsx", "csv", "pdf", "html", "unknown-option", "sync"]) {
    it(`refreshes ODS constant-formula dependents (${variant}, ${target})`, async () => {
      const source = new Uint8Array(await readFile(new URL(`./fixtures/literal-chain-${variant}.ods`, import.meta.url)));
      const before = source.slice(), sentinel = new TextEncoder().encode("existing destination");
      const first = variant === "input" ? 25 : 30;
      const format = target === "unknown-option" || target === "sync" ? "xlsx" : target;
      const path = `/out/input.${format}`;
      for (const route of target === "sync" ? ["sync"] : ["map", "file", "command"]) {
        const files = new Map<string, Uint8Array>([["/input.ods", source], [path, sentinel]]), fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/out");
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
        if (target === "unknown-option") args.unshift("--unknown-option");
        let stderr = "";
        const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
        const result = route === "sync" ? runSofficeCliSync(args, files) : route === "map" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        const output = route === "map" || route === "sync" ? files.get(path)! : await readFuseFile(fs, path);
        assert.deepEqual(source, before);
        assert.deepEqual(route === "map" || route === "sync" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), before);
        const error = "stderr" in result ? result.stderr : stderr;
        if (target === "sync" || target === "unknown-option" || (target === "html" && variant !== "edited-nochart")) {
          assert.notEqual(result.exitCode, 0);
          assert.ok(error.length > 0);
          if (target === "sync") assert.ok(error.includes("requires the asynchronous runSofficeCli API"));
          assert.deepEqual(output, sentinel);
          continue;
        }
        assert.equal(result.exitCode, 0, error);
        assert.equal(error, "");
        if (target === "pdf") {
          const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
          const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y)
            .sort((a, b) => a.bbox[0] - b.bbox[0]).map(g => g.unicode).join(""));
          assert.ok(rows.includes(`${first}${first * 2}`), JSON.stringify(rows));
          assert.ok(rows.includes(`${first + 375}${(first + 375) * 2}`), JSON.stringify(rows));
          continue;
        }
        const book = XLSX.read(output.slice(), { type: "array" }), sheet = book.Sheets[book.SheetNames[0]!]!;
        for (let row = 2; row <= 17; row++) {
          const value = first + (row - 2) * 25;
          assert.equal(sheet[`A${row}`]?.v, value, `${route}: A${row}`);
          assert.equal(sheet[`B${row}`]?.v, value * 2, `${route}: B${row}`);
          if (target === "xlsx") {
            assert.equal(sheet[`A${row}`]?.f, row === 2 ? variant === "numeric-input" ? undefined : String(first) : `A${row - 1}+25`);
            assert.equal(sheet[`B${row}`]?.f, `A${row}*2`);
          }
        }
        if (target === "xlsx") {
          assert.deepEqual(book.SheetNames, ["Hoja1"]);
          const parts = readZipArchiveEntries(output);
          const chart = parts.get("xl/charts/odf1-1.xml");
          assert.equal(!!chart, variant !== "edited-nochart");
          if (chart) {
            const xml = new TextDecoder().decode(chart);
            assert.ok(xml.includes("<c:lineChart>"));
            assert.ok(xml.includes("'Hoja1'!$A$2:$A$17"));
            assert.ok(xml.includes("'Hoja1'!$B$2:$B$17"));
            assert.ok(xml.includes('<c:symbol val="square"/><c:size val="8"/>'));
            assert.ok(xml.includes('<a:srgbClr val="004586"/>'));
          }
        }
      }
    });
  }
}

it("refreshes cached numeric constant expressions without reinterpreting dialect-sensitive functions", async () => {
  const formulas = ["30", "(2+4)*5", "-(-30)", "3000%", "SUM(10;20)", "DAY(2)", "SUM(&quot;2&quot;;3)"];
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row>${formulas.map(formula => `<table:table-cell table:formula="of:=${formula}" office:value-type="float" office:value="25"/>`).join("")}
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const sheet = XLSX.read(files.get("/input.xlsx")!.slice()).Sheets.Data!;
  for (const address of ["A1", "B1", "C1", "D1", "E1"]) assert.equal(sheet[address]?.v, 30, address);
  for (const address of ["F1", "G1"]) assert.equal(sheet[address]?.v, 25, address);
});
