import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

async function control(unsupported: boolean) {
  const source = await readFile(new URL("./fixtures/safe-bash-command-ssconvert/ods/conditionalformat_rangelist.ods", import.meta.url));
  const entries = readZipArchiveEntries(source);
  let content = new TextDecoder().decode(entries.get("content.xml")!);
  content = content.replaceAll('apply-style-name="Default"', 'apply-style-name="Result"')
    .replaceAll('table:style-name="ce1"/>', 'table:style-name="ce1" office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>');
  if (unsupported) content = content.replace('calcext:value="=1"', 'calcext:value="unsupported(1)"');
  return createStoredZipArchive({ ...Object.fromEntries(entries), "content.xml": new TextEncoder().encode(content) });
}
for (const route of ["bytes", "file"]) {
  it(`preserves the disjoint ODS control's differential text formatting through XLSX (${route})`, async () => {
    const input = await control(false), files = new Map([["/control.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/control.ods", input);
    const result = route === "bytes" ? await runSofficeCli(["--headless", "--convert-to", "xlsx", "/control.ods"], files)
      : await runSofficeFileCli(["--headless", "--convert-to", "xlsx", "/control.ods"], {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    if (route === "file") files.set("/control.xlsx", await readFuseFile(filesystem, "/control.xlsx"));
    const pdfResult = await runSofficeCli(["--convert-to", "pdf", "/control.xlsx"], files);
    assert.equal(pdfResult.exitCode, 0, pdfResult.stderr);
    const pdf = PdfDocument.load(files.get("/control.pdf")!);
    const display = pdf.getPage(0).evaluateDisplayList();
    const ones = display.glyphs.filter(glyph => glyph.unicode === "1" && glyph.fontName?.includes("Bold"));
    assert.equal(ones.length, 2);
    for (const glyph of ones) assert.match(glyph.fontName ?? "", /Bold.*(Italic|Oblique)/);
    assert.ok(display.paths.length >= 2, "both numeric ones retain their underlines");
  });
  it(`exports cell values when a conditional rule has no XLSX equivalent (${route})`, async () => {
    const input = await control(true), saved = new TextEncoder().encode("saved workbook");
    const files = new Map([["/control.ods", input], ["/control.xlsx", saved]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/control.ods", input); await writeFuseFile(filesystem, "/control.xlsx", saved);
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(["--convert-to", "xlsx", "/control.ods"], files)
      : await runSofficeFileCli(["--convert-to", "xlsx", "/control.ods"], {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get("/control.xlsx")! : await readFuseFile(filesystem, "/control.xlsx");
    const entries = readZipArchiveEntries(output);
    assert.ok(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")).includes("<v>1</v>"));
    assert.deepEqual(route === "bytes" ? files.get("/control.ods") : await readFuseFile(filesystem, "/control.ods"), input);
  });
}
