import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const route of ["async", "command"]) it(`prints preserved XLSX font charsets without changing output (${route})`, async () => {
  async function convert(input: Uint8Array, format: string, success = true) {
    const destination = `/out/input.${format}`;
    const sentinel = new TextEncoder().encode("existing output");
    const files = new Map([["/input.xlsx", input], [destination, sentinel]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/out");
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
    const output = route === "async" ? files.get(destination)! : await readFuseFile(fs, destination);
    if (!success) assert.deepEqual(output, sentinel);
    return output;
  }
  // LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
  // sc/qa/unit/data/xlsx/tdf122716_font_with_charset.xlsx
  // SHA256 466ae7b3fb4dfb5c8ad658c3473275847a17fc5a954717fa333ae6dfb81f7633.
  const original = new Uint8Array(await readFile(new URL("./fixtures/font-charset.xlsx", import.meta.url)));
  const originalPdf = await convert(original, "pdf");
  assert.ok(PdfDocument.load(originalPdf).extractText().includes("Šampūnas"));
  assert.deepEqual(await convert(await convert(original, "xlsx"), "pdf"), originalPdf);
  const sentinel = new TextEncoder().encode("existing output");
  const files = new Map([["/input.xlsx", original], ["/out/input.xlsx", sentinel]]);
  assert.equal(runSofficeCliSync(["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"], files).exitCode, 1);
  assert.deepEqual(files.get("/out/input.xlsx"), sentinel);

  for (const format of ["pdf", "csv", "html"]) {
    let reference: Uint8Array | undefined;
    for (const charsets of [[undefined, undefined], ["0", "0"], ["204", "204"], ["0", "204"]]) {
      const parts = {
        ...xlsxMetadata("Data"),
        "xl/styles.xml": '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2">' +
          charsets.map(charset => '<font><name val="Liberation Sans"/><sz val="11"/>' + (charset === undefined ? "" : `<charset val="${charset}"/>`) + '</font>').join("") +
          '</fonts><cellXfs count="2"><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="0" t="inlineStr"><is><t>Šampūnas</t></is></c></row><row r="2"><c r="A2" s="1" t="inlineStr"><is><t>Шампунь</t></is></c></row></sheetData></worksheet>'
      };
      const archive = () => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
      const output = await convert(archive(), format);
      if (reference) assert.deepEqual(output, reference, `${format} ignores charset metadata`);
      reference = output;
      if (format === "pdf") {
        parts["xl/styles.xml"] = parts["xl/styles.xml"].replaceAll("</font>", '<vertAlign val="superscript"/></font>');
        await convert(archive(), format, false);
      }
    }
  }
});
