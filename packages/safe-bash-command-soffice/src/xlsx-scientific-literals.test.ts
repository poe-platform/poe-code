import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const [pattern, expected] of [['|0|e-|0|', '|1|e|5|'], ['"|"0E-0"|"', '|1E5|']] as const) {
  it(`exports uncached shared TEXT with ${pattern} to PDF`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const source = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(xlsxMetadata("Scientific")).map(([path, xml]) => [path, encode(xml)])),
      "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="3" width="24" customWidth="1"/></cols><sheetData>
        <row r="10"><c r="A10" t="str"><f t="shared" ref="A10:A11" si="0">TEXT(C10,B10)</f><v>cached master</v></c></row>
        <row r="11"><c r="A11" t="str"><f t="shared" si="0"/></c><c r="B11" t="inlineStr"><is><t>${pattern}</t></is></c><c r="C11"><v>123456.789</v></c></row>
      </sheetData></worksheet>`)
    });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const text = PdfDocument.load(await readFuseFile(fs, "/out/input.pdf")).extractText();
    assert.ok(text.includes(expected), text);
    assert.ok(text.includes("cached master"), text);
  });
}
