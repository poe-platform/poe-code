import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core sc/qa/uitest/data/autofilter/tdf142579_cond_format.ods,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0.
for (const control of ["original", "no-rule", "unsupported"]) for (const format of ["pdf", "xlsx", "csv"]) {
  it(`converts duplicate highlighting (${control}, ${format}) consistently and atomically`, async () => {
    const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/tdf142579_cond_format.ods", import.meta.url)));
    let xml = new TextDecoder().decode(entries.get("content.xml")!);
    if (control === "no-rule") {
      const start = xml.indexOf("<calcext:conditional-formats>");
      assert.ok(start >= 0);
      xml = xml.slice(0, start) + xml.slice(xml.indexOf("</calcext:conditional-formats>") + "</calcext:conditional-formats>".length);
    }
    if (control === "unsupported") xml = xml.replace('calcext:value="duplicate"', 'calcext:value="unsupported-duplicate"');
    entries.set("content.xml", new TextEncoder().encode(xml));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const saved = new TextEncoder().encode("existing destination");
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      const destination = `/input.${format}`, files = new Map([["/input.ods", input], [destination, saved]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input); await writeFuseFile(fs, destination, saved);
      const args = ["--headless", "--convert-to", format, "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const output = route === "async" ? files.get(destination)! : await readFuseFile(fs, destination);
      if (control === "unsupported" && format !== "csv") {
        assert.equal(result.exitCode, 1);
        assert.match("stderr" in result ? result.stderr : stderr, /conditional formatting/);
        assert.deepEqual(output, saved);
        continue;
      }
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      if (format === "csv") {
        assert.equal(new TextDecoder().decode(output), "Another\n10\n13\n12.56\n23.45\n23\n10\n12.56\n12\n");
        continue;
      }
      let pdfBytes = output;
      if (format === "xlsx") {
        const sheetXml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!);
        if (control === "original") {
          assert.ok(sheetXml.includes("SUMPRODUCT("));
          assert.ok(!sheetXml.includes("ODF.SUMPRODUCT("), "XLSX must use a portable SUMPRODUCT function name");
        }
        const roundtrip = new Map([["/export.xlsx", output]]);
        const converted = await runSofficeCli(["--convert-to", "pdf", "/export.xlsx"], roundtrip);
        assert.equal(converted.exitCode, 0, converted.stderr);
        pdfBytes = roundtrip.get("/export.pdf")!;
      }
      const display = PdfDocument.load(pdfBytes).getPage(0).evaluateDisplayList();
      const red = display.glyphs.filter(glyph => Math.round((glyph.color.r) * 255) === 204 && glyph.color.g === 0);
      const lines = new Map<number, string>();
      for (const glyph of red) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.deepEqual([...lines.values()], control === "original" ? ["10", "12.56", "10", "12.56"] : []);
      const pink = display.paths.filter(path => path.fillColor && Math.round(path.fillColor.r * 255) === 255 && Math.round(path.fillColor.g * 255) === 204 && Math.round(path.fillColor.b * 255) === 204);
      assert.equal(pink.length, control === "original" ? 4 : 0);
    }
  });
}
