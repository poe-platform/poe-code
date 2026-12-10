import { xlsxMetadata } from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["async", "sync", "file"]) for (const format of route === "sync" ? ["csv", "txt", "html"] : ["csv", "txt", "html", "pdf"]) {
  it(`${route} decodes XLSX string escapes in ${format}`, async () => {
    const encoded = "line1_x000D_\nline2 a_x005F_x000D_b _x0041_ _xD83D__xDE00_ _xZZZZ_";
    const expected = "line1\nline2 a_x000D_b A 😀 _xZZZZ_";
    const encode = (text: string) => new TextEncoder().encode(text);
    const bytes = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(xlsxMetadata("Sheet1")).map(([path, xml]) => [path, encode(xml)])),
      "xl/_rels/workbook.xml.rels": encode(xlsxMetadata("Sheet1")["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>')),
      "xl/sharedStrings.xml": encode(`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${encoded}</t></si></sst>`),
      "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="s"><v>0</v></c></row><row><c t="inlineStr"><is><t>${encoded}</t></is></c></row><row><c t="str"><f>"cached"</f><v>${encoded}</v></c></row></sheetData></worksheet>`)
    });
    const files = new Map([["/notes.xlsx", bytes]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/notes.xlsx", bytes);
    const args = ["--headless", "--convert-to", format, "/notes.xlsx"];
    const result = await (route === "file"
      ? runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } })
      : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file");
    const output = route === "file" ? await readFuseFile(fs, `/notes.${format}`) : files.get(`/notes.${format}`)!;
    const text = format === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
    if (format === "csv") assert.equal(text, Array(3).fill(`"${expected}"\n`).join(""));
    else {
      assert.ok(text.includes("a_x000D_b"), text);
      assert.ok(!text.includes("line1_x000D_"), text);
      assert.ok(!text.includes("_x0041_"), text);
    }
  });
}

it("decodes escapes, protected underscores, CRLF and surrogate pairs across retained pages", async () => {
  const values = ["_x000D_\n", "_x005F_x000D_", "_xD83D__xDE00_", "😀", "_xZZZZ_"];
  for (const value of values) for (let padding = 16368; padding < 16388; padding++) {
    const text = "a".repeat(padding) + value + "tail";
    const bytes = createStoredZipArchive({ "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><row><c t="inlineStr"><is><t>${text}</t></is></c></row></worksheet>`) });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/notes.xlsx", bytes);
    const expected = await runSofficeCli(["--cat", "/notes.xlsx"], new Map([["/notes.xlsx", bytes]]));
    let stdout = "";
    const decoder = new TextDecoder();
    const result = await runSofficeFileCli(["--cat", "/notes.xlsx"], { filesystem:fs,
      stdout: { async write(bytes) { stdout += decoder.decode(bytes, { stream: true }); } }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout + decoder.decode(), expected.stdout, `${value} at ${padding}`);
  }
});
